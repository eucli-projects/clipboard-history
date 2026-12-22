#!/usr/bin/env node
/**
 * 浏览器直连档托管进程：启动真实 backend-rs（解析 stdout ready JSON），
 * 再启动 Vite dev server，并通过 /__clipboard_history_dev_endpoint 暴露连接元数据。
 * 支持 CLI 参数与环境变量（严格优先级 CLI > Env），纯 Node ESM，零第三方依赖。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(SCRIPT_DIR, '..')
const BACKEND_READY_TIMEOUT_MS = 30_000
const VITE_READY_TIMEOUT_MS = 30_000
const PROBE_INTERVAL_MS = 100
const DEV_ENDPOINT_PATH = '/__clipboard_history_dev_endpoint'
const BACKEND_EXE_BASE = 'clipboard-history-backend'

class HarnessError extends Error {}

function parseCliArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    const readVal = (flag) => {
      if (i + 1 >= argv.length) throw new HarnessError(`参数 ${flag} 缺少取值`)
      i += 1
      return argv[i]
    }
    if (token === '--web-port') out.webPort = readVal('--web-port')
    else if (token.startsWith('--web-port=')) out.webPort = token.slice('--web-port='.length)
    else if (token === '--data-dir') out.dataDir = readVal('--data-dir')
    else if (token.startsWith('--data-dir=')) out.dataDir = token.slice('--data-dir='.length)
    else if (token === '--temp-dir') out.tempDir = readVal('--temp-dir')
    else if (token.startsWith('--temp-dir=')) out.tempDir = token.slice('--temp-dir='.length)
    else if (token === '--backend-bin') out.backendBin = readVal('--backend-bin')
    else if (token.startsWith('--backend-bin=')) out.backendBin = token.slice('--backend-bin='.length)
    else if (token === '--backend-port') out.backendPort = readVal('--backend-port')
    else if (token.startsWith('--backend-port=')) out.backendPort = token.slice('--backend-port='.length)
    else if (token === '--vite-cache-dir') out.viteCacheDir = readVal('--vite-cache-dir')
    else if (token.startsWith('--vite-cache-dir=')) out.viteCacheDir = token.slice('--vite-cache-dir='.length)
    else throw new HarnessError(`未知参数：${token}`)
  }
  return out
}

function readRequired(cliVal, envName) {
  const value = cliVal !== undefined ? String(cliVal).trim() : String(process.env[envName] || '').trim()
  if (!value) throw new HarnessError(`缺少必需配置（CLI 或环境变量 ${envName}）`)
  return value
}

function isFile(candidate) {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function resolvePort(cliVal, envName, { allowZero = false, optional = false } = {}) {
  const raw = cliVal !== undefined ? String(cliVal).trim() : String(process.env[envName] || '').trim()
  if (!raw) {
    if (optional) return null
    throw new HarnessError(`缺少必需端口配置（CLI 或环境变量 ${envName}）`)
  }
  const port = Number(raw)
  const valid = Number.isInteger(port) && ((port >= 1 && port <= 65535) || (allowZero && port === 0))
  if (!valid) {
    throw new HarnessError(`端口配置不合法（${envName}）：${raw}`)
  }
  return port
}

function hostTuple() {
  const result = spawnSync('rustc', ['--print', 'host-tuple'], { encoding: 'utf8' })
  if (result.error || result.status !== 0) return null
  const tuple = String(result.stdout || '').trim()
  return tuple || null
}

function executableName(tuple) {
  return process.platform === 'win32' ? `${BACKEND_EXE_BASE}-${tuple}.exe` : `${BACKEND_EXE_BASE}-${tuple}`
}

/**
 * 定位已编译的 backend-rs：显式参数/环境变量 > 已装配包内 sidecar > src-tauri/binaries > 默认编译目录。
 */
export function resolveBackendBinary(root, env = process.env, explicitCli = '') {
  const explicit = String(explicitCli || env.CLIPBOARD_HISTORY_BACKEND_BIN || '').trim()
  if (explicit) {
    const resolved = path.resolve(explicit)
    if (!isFile(resolved)) throw new HarnessError(`backend 二进制文件不存在：${resolved}`)
    return resolved
  }

  const plainName = process.platform === 'win32' ? `${BACKEND_EXE_BASE}.exe` : BACKEND_EXE_BASE
  for (const rel of [
    path.join('dist-app', 'v5-windows', 'package', plainName),
    path.join('dist-app', 'v5-windows-dev', 'package', plainName),
  ]) {
    const candidate = path.join(root, rel)
    if (isFile(candidate)) return candidate
  }

  const binariesDir = path.join(root, 'src-tauri', 'binaries')
  const tuple = hostTuple()
  if (tuple) {
    const candidate = path.join(binariesDir, executableName(tuple))
    if (isFile(candidate)) return candidate
  }
  if (fs.existsSync(binariesDir)) {
    const suffix = process.platform === 'win32' ? '.exe' : ''
    const candidates = fs
      .readdirSync(binariesDir)
      .filter((name) => name.startsWith(`${BACKEND_EXE_BASE}-`) && name.endsWith(suffix) && !name.startsWith(`${BACKEND_EXE_BASE}-.sea`))
      .map((name) => path.join(binariesDir, name))
      .filter(isFile)
    if (candidates.length === 1) return candidates[0]
    if (candidates.length > 1) {
      throw new HarnessError(`src-tauri/binaries 存在多个 backend 候选，请通过 --backend-bin 或 CLIPBOARD_HISTORY_BACKEND_BIN 指定：${candidates.join(', ')}`)
    }
  }

  for (const profile of ['debug', 'release']) {
    const candidate = path.join(root, 'backend-rs', 'target', profile, plainName)
    if (isFile(candidate)) return candidate
  }
  throw new HarnessError('未找到已编译的 clipboard-history-backend')
}

function resolveViteEntry(root) {
  const require = createRequire(path.join(root, 'package.json'))
  const packagePath = require.resolve('vite/package.json')
  const entry = path.join(path.dirname(packagePath), 'bin', 'vite.js')
  if (!isFile(entry)) throw new HarnessError(`Vite 入口不存在：${entry}（请先安装项目依赖）`)
  return entry
}

function forwardLines(stream, prefix) {
  let buffered = ''
  const flush = (line) => {
    const text = line.trimEnd()
    if (text) process.stdout.write(`${prefix} ${text}\n`)
  }
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    buffered += chunk
    const lines = buffered.split(/\r?\n/)
    buffered = lines.pop() ?? ''
    for (const line of lines) flush(line)
  })
  stream.on('end', () => {
    if (buffered) flush(buffered)
    buffered = ''
  })
}

function validateReadyPayload(payload) {
  if (!payload || typeof payload !== 'object') throw new HarnessError('backend ready 载荷不是对象')
  if (payload.type !== 'ready') return null
  const ipc = payload.ipc
  if (!ipc || typeof ipc !== 'object') throw new HarnessError('backend ready 载荷缺少 ipc')
  const url = String(ipc.url || '')
  const imageBaseUrl = String(ipc.imageBaseUrl || '')
  if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new HarnessError(`backend WebSocket 地址不合法：${url}`)
  if (!/^http:\/\/127\.0\.0\.1:\d+\/images$/.test(imageBaseUrl)) {
    throw new HarnessError(`backend 图片服务地址不合法：${imageBaseUrl}`)
  }
  return { url, imageBaseUrl }
}

async function waitForBackendReady(child, stderrTail) {
  return await new Promise((resolve, reject) => {
    let buffered = ''
    const timer = setTimeout(() => {
      cleanup()
      reject(new HarnessError(`backend 在 ${BACKEND_READY_TIMEOUT_MS}ms 内未输出 ready`))
    }, BACKEND_READY_TIMEOUT_MS)
    const onData = (chunk) => {
      buffered += chunk.toString('utf8')
      const lines = buffered.split(/\r?\n/)
      buffered = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.trim()) continue
        let payload
        try {
          payload = JSON.parse(line)
        } catch {
          process.stdout.write(`[backend] ${line}\n`)
          continue
        }
        const ready = validateReadyPayload(payload)
        if (ready) {
          cleanup()
          resolve(ready)
          return
        }
        process.stdout.write(`[backend] ${line}\n`)
      }
    }
    const onExit = (code, signal) => {
      cleanup()
      const tail = stderrTail.join('\n').trim()
      reject(new HarnessError(`backend 提前退出（code=${code ?? 'null'} signal=${signal ?? 'null'}）${tail ? `\n${tail}` : ''}`))
    }
    const cleanup = () => {
      clearTimeout(timer)
      child.stdout?.off('data', onData)
      child.off('exit', onExit)
    }
    child.stdout?.on('data', onData)
    child.once('exit', onExit)
  })
}

async function waitForViteReady(port) {
  const url = `http://127.0.0.1:${port}${DEV_ENDPOINT_PATH}`
  const deadline = Date.now() + VITE_READY_TIMEOUT_MS
  let lastError = null
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { cache: 'no-store' })
      if (response.ok) return
      lastError = new Error(`HTTP ${response.status}`)
    } catch (error) {
      lastError = error
    }
    await delay(PROBE_INTERVAL_MS)
  }
  throw new HarnessError(`Vite 在 ${VITE_READY_TIMEOUT_MS}ms 内未就绪：${lastError?.message || '未知错误'}`)
}

function terminate(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    })
    return
  }
  try {
    child.kill('SIGTERM')
  } catch {
    // 子进程已退出时无需处理。
  }
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2))
  const backendBin = resolveBackendBinary(ROOT, process.env, cli.backendBin)
  const dataDir = path.resolve(readRequired(cli.dataDir, 'CLIPBOARD_HISTORY_DEV_DATA_DIR'))
  const tempDir = path.resolve(readRequired(cli.tempDir, 'CLIPBOARD_HISTORY_DEV_TEMP_DIR'))
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(tempDir, { recursive: true })
  const webPort = resolvePort(cli.webPort, 'CLIPBOARD_HISTORY_DEV_WEB_PORT')
  const backendPort = resolvePort(cli.backendPort, 'CLIPBOARD_HISTORY_DEV_BACKEND_PORT', {
    allowZero: true,
    optional: true,
  })
  const viteCacheDir = path.resolve(
    cli.viteCacheDir !== undefined && String(cli.viteCacheDir).trim() !== ''
      ? String(cli.viteCacheDir).trim()
      : (process.env.CLIPBOARD_HISTORY_VITE_CACHE_DIR || path.join(tempDir, 'vite-cache')),
  )
  const token = `ch-dev-${crypto.randomBytes(32).toString('hex')}`

  const backendArgs = ['-data-dir', dataDir, '-token', token, '-disable-os-monitor']
  if (backendPort !== null) {
    backendArgs.push('-port', String(backendPort))
  }

  const stderrTail = []
  const backend = spawn(backendBin, backendArgs, {
    cwd: ROOT,
    env: {
      ...process.env,
      FW_APP_DATA_DIR: dataDir,
      FW_APP_SESSION_TOKEN: token,
      CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
    },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  backend.stderr.setEncoding('utf8')
  backend.stderr.on('data', (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue
      stderrTail.push(line)
      if (stderrTail.length > 40) stderrTail.shift()
      process.stderr.write(`[backend:err] ${line}\n`)
    }
  })
  backend.on('error', (error) => {
    process.stderr.write(`[dev-web-harness] backend 启动失败：${error.message}\n`)
    process.exit(1)
  })

  let vite = null
  let stopping = false
  const shutdown = (code) => {
    if (stopping) return
    stopping = true
    terminate(vite)
    terminate(backend)
    process.exitCode = code
    setTimeout(() => process.exit(code), 500).unref()
  }

  process.on('SIGINT', () => shutdown(0))
  process.on('SIGTERM', () => shutdown(0))
  backend.once('exit', (code) => {
    if (!stopping) {
      process.stderr.write(`[dev-web-harness] backend 意外退出（code=${code ?? 'null'}）\n`)
      shutdown(1)
    }
  })

  try {
    const ready = await waitForBackendReady(backend, stderrTail)
    const endpointPayload = JSON.stringify({ ...ready, token, dataDir })

    const viteEntry = resolveViteEntry(ROOT)
    vite = spawn(
      process.execPath,
      [viteEntry, '--host', '127.0.0.1', '--port', String(webPort), '--strictPort'],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          CLIPBOARD_HISTORY_BROWSER_DIRECT: '1',
          CLIPBOARD_HISTORY_DEV_ENDPOINT: endpointPayload,
          CLIPBOARD_HISTORY_VITE_CACHE_DIR: viteCacheDir,
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    forwardLines(vite.stdout, '[vite]')
    forwardLines(vite.stderr, '[vite:err]')
    vite.on('error', (error) => {
      process.stderr.write(`[dev-web-harness] Vite 启动失败：${error.message}\n`)
      shutdown(1)
    })
    vite.once('exit', (code) => {
      if (!stopping) {
        process.stderr.write(`[dev-web-harness] Vite 意外退出（code=${code ?? 'null'}）\n`)
        shutdown(1)
      }
    })

    await waitForViteReady(webPort)
    process.stdout.write(`[dev-web-harness] ready web=http://127.0.0.1:${webPort} backend=${ready.url} data=${dataDir}\n`)
    // 托管进程常驻，直到调用方终止进程树或子进程异常退出。
    await new Promise(() => {})
  } catch (error) {
    process.stderr.write(`[dev-web-harness] ${error instanceof Error ? error.message : String(error)}\n`)
    shutdown(1)
  }
}

main().catch((error) => {
  process.stderr.write(`[dev-web-harness] ${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})

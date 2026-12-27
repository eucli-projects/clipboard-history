#!/usr/bin/env node
// verify-isolation：clipboard-history 完整自隔离自检器（零外部租约依赖）。
//
// 自动校验 5 项硬事实：
//   1. 同机双实例并发隔离：backend-rs 侧车双实例（及 Windows 真机双桌面实例）并发运行、端口/数据/令牌互不串扰；
//   2. 数据目录锁冲突拒绝：向运行中侧车的数据目录再启第二份实例，断言非零退出并报 CLIPBOARD_HISTORY_DATA_DIR_IN_USE；
//   3. 端口冲突显式拒绝：向已占用端口启动侧车，断言非零退出且不输出 ready 帧；
//   4. 参数覆盖优先级：验证 CLI > Env > launch.local.json > 默认值（侧车 + 桌面壳）；
//   5. 零越界与停机清零：停机后全部端口关闭、残留进程为 0、哨兵用户主目录全空、源码工作区零改动。
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  assertSentinelClean,
  attachPageTarget,
  canonicalPath,
  createSentinelHome,
  createSession,
  evaluate,
  isWithin,
  listPageTargets,
  occupyLoopbackPort,
  processTree,
  processesMentioning,
  reserveLoopbackPorts,
  samePath,
  visibleHostWindowsForPids,
  waitForCondition,
} from '../../common/node-cdp/index.mjs'
import { ensureBackendBinary } from '../../common/node-app/backend-binary.mjs'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const IS_WINDOWS = process.platform === 'win32'
const SIDECAR_EXE_NAME = IS_WINDOWS ? 'clipboard-history-backend.exe' : 'clipboard-history-backend'
const APP_EXE_NAME = 'clipboard-history-app.exe'
const APP_DIR_CANDIDATES = ['dist-app/v5-windows/package', 'dist-app/v5-windows-dev/package']
const APP_PAGE_URL_PREFIXES = ['http://tauri.localhost', 'http://127.0.0.1']
const IMAGE_PROBE_TIMEOUT_MS = 5_000

const TOPBAR_READY_EXPRESSION = `(() => {
  const topbar = document.querySelector('[data-area="topbar"]')
  const clipboardButton = document.querySelector('[aria-label="剪贴板历史"]')
  return !!topbar && clipboardButton instanceof HTMLButtonElement && !clipboardButton.disabled
})()`

const HELP_TEXT = `完整隔离自检器（verify-isolation）

用法：
  node .dev-tools/general-verification-tools/verify-app-isolation/run.mjs [选项]

选项：
  --backend-exe <path>  复用指定 backend-rs 侧车二进制（默认优先复用已装配/预编译未陈旧侧车）
  --app-dir <dir>       复用指定 Windows 桌面装配目录（含 ${APP_EXE_NAME}）
  --build-if-missing    桌面包缺失时自动构建 pnpm run build:app:dev（Windows 默认开启）
  --sidecar-only        只校验 backend-rs 侧车隔离（跳过 Windows 桌面真机实例）
  -h, --help            显示本帮助
`

export function parseArgs(argv) {
  const options = {
    backendExe: '',
    appDir: '',
    buildIfMissing: IS_WINDOWS,
    sidecarOnly: !IS_WINDOWS,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--backend-exe') {
      const val = argv[i + 1]
      if (!val || val.startsWith('-')) throw new Error('参数 --backend-exe 缺少取值')
      options.backendExe = val
      i += 1
    } else if (arg === '--app-dir') {
      const val = argv[i + 1]
      if (!val || val.startsWith('-')) throw new Error('参数 --app-dir 缺少取值')
      options.appDir = val
      i += 1
    } else if (arg === '--build-if-missing') {
      options.buildIfMissing = true
    } else if (arg === '--sidecar-only') {
      options.sidecarOnly = true
    } else if (arg === '-h' || arg === '--help') {
      options.help = true
    } else {
      throw new Error(`未知参数：${arg}`)
    }
  }
  return options
}

function log(msg) {
  process.stdout.write(`[verify-isolation] ${msg}\n`)
}

function assert(cond, message) {
  if (!cond) throw new Error(message)
}

function hasAppPackage(dir) {
  return (
    fs.existsSync(dir) &&
    fs.statSync(dir).isDirectory() &&
    fs.existsSync(path.join(dir, APP_EXE_NAME)) &&
    fs.existsSync(path.join(dir, SIDECAR_EXE_NAME))
  )
}

function resolveAppDir(options) {
  if (options.appDir) {
    const candidate = path.resolve(options.appDir)
    if (!hasAppPackage(candidate)) throw new Error(`--app-dir 未包含 ${APP_EXE_NAME} 与 ${SIDECAR_EXE_NAME}：${candidate}`)
    return candidate
  }
  for (const rel of APP_DIR_CANDIDATES) {
    const candidate = path.join(REPO_ROOT, rel)
    if (hasAppPackage(candidate)) return candidate
  }
  if (!options.buildIfMissing) {
    throw new Error(`未找到桌面应用包：${APP_DIR_CANDIDATES.join('、')}`)
  }
  log('桌面应用包缺失，执行 pnpm run build:app:dev')
  const build = spawnSync(
    process.env.ComSpec || 'cmd.exe',
    ['/d', '/s', '/c', 'pnpm run build:app:dev'],
    { cwd: REPO_ROOT, stdio: 'inherit', windowsHide: true },
  )
  if (build.error || build.status !== 0) {
    throw new Error(`pnpm run build:app:dev 失败（status=${build.status ?? 'null'}）`)
  }
  for (const rel of APP_DIR_CANDIDATES) {
    const candidate = path.join(REPO_ROOT, rel)
    if (hasAppPackage(candidate)) return candidate
  }
  throw new Error('构建完成但仍未找到桌面应用包')
}

export function parseReadyFrame(stdoutText) {
  for (const rawLine of String(stdoutText || '').split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    try {
      const parsed = JSON.parse(line)
      if (parsed?.type === 'ready' && typeof parsed?.ipc?.url === 'string') {
        const url = parsed.ipc.url
        const imageBaseUrl = String(parsed.ipc.imageBaseUrl || '')
        const port = Number(new URL(url).port)
        const imagePort = imageBaseUrl ? Number(new URL(imageBaseUrl).port) : 0
        if (Number.isInteger(port) && port > 0 && Number.isInteger(imagePort) && imagePort > 0) {
          return {
            url,
            port,
            imageBaseUrl,
            imagePort,
            dataDir: typeof parsed.dataDir === 'string' ? parsed.dataDir : '',
          }
        }
      }
    } catch {
      // Ignore non-JSON log lines.
    }
  }
  return null
}

async function waitForSidecarReady(proc, label) {
  return waitForCondition(
    `${label} ready 帧`,
    () => {
      if (proc.exited()) {
        throw new Error(`${label} 提前退出（code=${proc.exitInfo()?.code}）：\n${proc.stderr() || proc.stdout()}`)
      }
      return parseReadyFrame(proc.stdout())
    },
    { timeoutMs: 20_000, intervalMs: 100 },
  )
}

async function rpcCall(wsUrl, token, method, params = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(token)}`)
    const id = `iso-${crypto.randomBytes(4).toString('hex')}`
    const timer = setTimeout(() => {
      try {
        ws.close()
      } catch {
        // Already closed.
      }
      reject(new Error(`RPC ${method} 超时`))
    }, 10_000)

    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ id, type: 'request', method, params }))
    })
    ws.addEventListener('message', (event) => {
      const frame = JSON.parse(String(event.data))
      if (frame.id !== id) return
      clearTimeout(timer)
      ws.close()
      if (frame.ok !== true) reject(new Error(`RPC ${method} 失败：${JSON.stringify(frame.error)}`))
      else resolve(frame.result)
    })
    ws.addEventListener('error', () => {
      clearTimeout(timer)
      reject(new Error(`无法连接 ${wsUrl}`))
    })
  })
}

async function wsHandshakeRejected(wsUrl, wrongToken) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(wrongToken)}`)
    const timer = setTimeout(() => {
      try {
        ws.close()
      } catch {
        // Ignore close error.
      }
      resolve(false)
    }, 5_000)
    ws.addEventListener('open', () => {
      clearTimeout(timer)
      ws.close()
      resolve(false)
    })
    ws.addEventListener('error', () => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

async function imageHttpStatusWithToken(imageBaseUrl, token, { timeoutMs = IMAGE_PROBE_TIMEOUT_MS } = {}) {
  const response = await fetch(
    `${imageBaseUrl}?ref=probe.png&token=${encodeURIComponent(token)}`,
    { signal: AbortSignal.timeout(timeoutMs) },
  )
  return response.status
}

async function verifySidecarIsolation(session, backendExe) {
  const alphaDir = canonicalPath(path.join(session.dataDir, 'sidecar-alpha'))
  const betaDir = canonicalPath(path.join(session.dataDir, 'sidecar-beta'))
  const alphaSentinel = createSentinelHome(session.rootDir, 'sentinel-sidecar-alpha')
  const betaSentinel = createSentinelHome(session.rootDir, 'sentinel-sidecar-beta')
  const alphaToken = `tok-alpha-${crypto.randomBytes(8).toString('hex')}`
  const betaToken = `tok-beta-${crypto.randomBytes(8).toString('hex')}`

  // 1. 同机双实例并发隔离
  const alpha = session.spawn(
    'sidecar-alpha',
    backendExe,
    ['-data-dir', alphaDir, '-token', alphaToken, '-port', '0', '-image-port', '0', '-disable-os-monitor'],
    { cwd: REPO_ROOT, env: session.isolatedEnv({}, { sentinelOverride: alphaSentinel }) },
  )
  const beta = session.spawn(
    'sidecar-beta',
    backendExe,
    ['-data-dir', betaDir, '-token', betaToken, '-port', '0', '-image-port', '0', '-disable-os-monitor'],
    { cwd: REPO_ROOT, env: session.isolatedEnv({}, { sentinelOverride: betaSentinel }) },
  )

  const alphaReady = await waitForSidecarReady(alpha, 'sidecar-alpha')
  const betaReady = await waitForSidecarReady(beta, 'sidecar-beta')
  for (const port of [alphaReady.port, alphaReady.imagePort, betaReady.port, betaReady.imagePort]) {
    session.trackPort(port)
  }
  assert(alphaReady.port !== betaReady.port, `双实例动态 WebSocket 端口冲突：${alphaReady.port}`)
  assert(alphaReady.imagePort !== betaReady.imagePort, `双实例动态图片端口冲突：${alphaReady.imagePort}`)
  assert(samePath(alphaReady.dataDir, alphaDir), `alpha dataDir 不匹配：${alphaReady.dataDir}`)
  assert(samePath(betaReady.dataDir, betaDir), `beta dataDir 不匹配：${betaReady.dataDir}`)

  // 跨实例 token 拒绝
  assert(await wsHandshakeRejected(alphaReady.url, betaToken), '跨实例 WebSocket token 应被拒绝')
  const crossImageStatus = await imageHttpStatusWithToken(alphaReady.imageBaseUrl, betaToken)
  assert(crossImageStatus === 401, `跨实例图片服务 token 应返回 401，实际 ${crossImageStatus}`)

  // 写入 alpha 数据不得串扰 beta
  const alphaInit = await rpcCall(alphaReady.url, alphaToken, 'clipboardHistory.state.load')
  await rpcCall(alphaReady.url, alphaToken, 'clipboardHistory.collections.createFolder', {
    parentId: alphaInit.collections.rootId,
    name: 'alpha-isolated-only',
  })
  const alphaAfter = await rpcCall(alphaReady.url, alphaToken, 'clipboardHistory.state.load')
  const betaAfter = await rpcCall(betaReady.url, betaToken, 'clipboardHistory.state.load')
  const alphaHasFolder = Object.values(alphaAfter.collections.nodes || {}).some(
    (node) => node?.type === 'folder' && node.name === 'alpha-isolated-only',
  )
  const betaHasFolder = Object.values(betaAfter.collections.nodes || {}).some(
    (node) => node?.type === 'folder' && node.name === 'alpha-isolated-only',
  )
  assert(alphaHasFolder, 'alpha 收藏夹未写入')
  assert(!betaHasFolder, 'beta 数据被 alpha 串扰')
  assert(fs.existsSync(path.join(alphaDir, '_meta.json')), 'alpha 数据目录缺少 _meta.json')
  assert(fs.existsSync(path.join(betaDir, '_meta.json')), 'beta 数据目录缺少 _meta.json')
  log(`PASS sidecar-dual-concurrent | alpha=${alphaReady.port}/${alphaReady.imagePort} beta=${betaReady.port}/${betaReady.imagePort}`)

  // 2. 数据目录锁冲突拒绝
  const conflictLock = session.spawn(
    'sidecar-lock-conflict',
    backendExe,
    ['-data-dir', alphaDir, '-token', 'conflict-tok', '-port', '0', '-disable-os-monitor'],
    { cwd: REPO_ROOT, env: session.isolatedEnv() },
  )
  const lockExit = await conflictLock.waitExit({ timeoutMs: 15_000 })
  assert(lockExit.code !== 0, '同 data-dir 第二份侧车预期非零退出，实际为 0')
  assert(
    conflictLock.stderr().includes('CLIPBOARD_HISTORY_DATA_DIR_IN_USE'),
    `锁冲突报错缺少 CLIPBOARD_HISTORY_DATA_DIR_IN_USE：${conflictLock.stderr()}`,
  )
  assert(parseReadyFrame(conflictLock.stdout()) === null, '锁冲突实例不应输出 ready 帧')
  const alphaStillOk = await rpcCall(alphaReady.url, alphaToken, 'clipboardHistory.state.load')
  assert(
    Object.values(alphaStillOk.collections.nodes || {}).some(
      (node) => node?.type === 'folder' && node.name === 'alpha-isolated-only',
    ),
    '锁冲突后 alpha 状态被破坏',
  )
  log('PASS sidecar-data-dir-lock-conflict | rejected with CLIPBOARD_HISTORY_DATA_DIR_IN_USE')

  // 3. 端口冲突显式拒绝
  const occupied = await occupyLoopbackPort()
  try {
    const portConflictDir = canonicalPath(path.join(session.dataDir, 'sidecar-port-conflict'))
    const conflictPort = session.spawn(
      'sidecar-port-conflict',
      backendExe,
      ['-data-dir', portConflictDir, '-token', 'port-tok', '-port', String(occupied.port), '-disable-os-monitor'],
      { cwd: REPO_ROOT, env: session.isolatedEnv() },
    )
    const portExit = await conflictPort.waitExit({ timeoutMs: 15_000 })
    assert(portExit.code !== 0, '端口冲突侧车预期非零退出，实际为 0')
    assert(parseReadyFrame(conflictPort.stdout()) === null, '端口冲突实例不应输出 ready 帧')
    log(`PASS sidecar-port-conflict | occupied=${occupied.port} rejected`)
  } finally {
    await occupied.close()
  }

  // 4. 参数覆盖优先级（Env 独立生效 + CLI > Env）
  const envDir = canonicalPath(path.join(session.dataDir, 'sidecar-from-env'))
  const cliDir = canonicalPath(path.join(session.dataDir, 'sidecar-from-cli'))
  const [envPort, envImagePort, cliPort, cliImagePort] = await reserveLoopbackPorts(4)
  const envToken = `tok-env-${crypto.randomBytes(6).toString('hex')}`
  const cliToken = `tok-cli-${crypto.randomBytes(6).toString('hex')}`

  const envOnly = session.spawn('sidecar-env-only', backendExe, [], {
    cwd: REPO_ROOT,
    env: session.isolatedEnv({
      FW_APP_DATA_DIR: envDir,
      FW_APP_SESSION_TOKEN: envToken,
      FW_APP_PORT: String(envPort),
      FW_APP_IMAGE_PORT: String(envImagePort),
      CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
    }),
  })
  const envReady = await waitForSidecarReady(envOnly, 'sidecar-env-only')
  session.trackPort(envPort)
  session.trackPort(envImagePort)
  assert(envReady.port === envPort, `Env 端口未生效：want=${envPort} got=${envReady.port}`)
  assert(envReady.imagePort === envImagePort, `Env 图片端口未生效：want=${envImagePort} got=${envReady.imagePort}`)
  assert(samePath(envReady.dataDir, envDir), 'Env dataDir 未生效')
  await rpcCall(envReady.url, envToken, 'clipboardHistory.state.load')
  await envOnly.stop()

  const untouchedEnvDir = canonicalPath(path.join(session.dataDir, 'sidecar-env-overridden'))
  const cliOverride = session.spawn(
    'sidecar-cli-override',
    backendExe,
    [
      '-data-dir',
      cliDir,
      '-token',
      cliToken,
      '-port',
      String(cliPort),
      '-image-port',
      String(cliImagePort),
      '-disable-os-monitor',
    ],
    {
      cwd: REPO_ROOT,
      env: session.isolatedEnv({
        FW_APP_DATA_DIR: untouchedEnvDir,
        FW_APP_SESSION_TOKEN: envToken,
        FW_APP_PORT: String(envPort),
        FW_APP_IMAGE_PORT: String(envImagePort),
      }),
    },
  )
  const cliReady = await waitForSidecarReady(cliOverride, 'sidecar-cli-override')
  session.trackPort(cliPort)
  session.trackPort(cliImagePort)
  assert(cliReady.port === cliPort, `CLI 端口未覆盖 Env：want=${cliPort} got=${cliReady.port}`)
  assert(cliReady.imagePort === cliImagePort, `CLI 图片端口未覆盖 Env：want=${cliImagePort} got=${cliReady.imagePort}`)
  assert(
    (await imageHttpStatusWithToken(cliReady.imageBaseUrl, envToken)) === 401,
    'CLI 令牌未覆盖 Env 令牌',
  )
  assert(samePath(cliReady.dataDir, cliDir), 'CLI dataDir 未覆盖 Env')
  await rpcCall(cliReady.url, cliToken, 'clipboardHistory.state.load')
  assert(!fs.existsSync(untouchedEnvDir), `被 CLI 覆盖的 Env 目录不应被创建：${untouchedEnvDir}`)
  await cliOverride.stop()
  log(`PASS sidecar-precedence | CLI(${cliPort}/${cliImagePort}) > Env(${envPort}/${envImagePort})`)

  await alpha.stop()
  await beta.stop()
  assertSentinelClean(alphaSentinel, 'sidecar-alpha')
  assertSentinelClean(betaSentinel, 'sidecar-beta')
}

async function waitForDesktopReady(cdpPort, proc, label) {
  let lastProbeError = ''
  let target
  try {
    target = await waitForCondition(
      `${label} CDP 页面目标`,
      async () => {
        if (proc.exited()) {
          throw new Error(`${label} 提前退出（code=${proc.exitInfo()?.code}）：\n${proc.stderr() || proc.stdout()}`)
        }
        try {
          const targets = await listPageTargets(cdpPort, { timeoutMs: 2_000 })
          const matched = targets.find((t) => APP_PAGE_URL_PREFIXES.some((p) => String(t.url || '').startsWith(p)))
          if (!matched) {
            lastProbeError = `targets=${JSON.stringify(targets.map((t) => ({ type: t.type, url: t.url })))}`
            return null
          }
          return matched
        } catch (err) {
          lastProbeError = String(err?.message || err)
          return null
        }
      },
      { timeoutMs: 60_000, intervalMs: 250 },
    )
  } catch (err) {
    const treeSummary = IS_WINDOWS
      ? JSON.stringify(
          processTree(proc.pid).map((p) => ({ pid: p.pid, name: p.name, cmd: String(p.commandLine || '').slice(0, 180) })),
        )
      : 'n/a'
    throw new Error(
      `${err.message}\n[diag] port=${cdpPort} exited=${proc.exited()} lastProbe=${lastProbeError}\n[diag] tree=${treeSummary}\n[diag] stdout=${proc.stdout().trim()}\n[diag] stderr=${proc.stderr().trim()}`,
    )
  }
  const conn = await attachPageTarget(target)
  try {
    await waitForCondition(
      `${label} 前端与侧车就绪`,
      async () => (await evaluate(conn, TOPBAR_READY_EXPRESSION)) === true,
      { timeoutMs: 60_000, intervalMs: 200 },
    )
    const state = await evaluate(
      conn,
      `(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke
        const status = await invoke('data_dir_status')
        const endpoint = await invoke('backend_endpoint')
        return { status, endpoint }
      })()`,
    )
    return state
  } finally {
    conn.close()
  }
}

async function verifyDesktopIsolation(session, sourceAppDir) {
  const appCopyA = path.join(session.tempDir, 'desktop-app-a')
  const appCopyB = path.join(session.tempDir, 'desktop-app-b')
  const appCopyPrec = path.join(session.tempDir, 'desktop-app-prec')
  for (const dir of [appCopyA, appCopyB, appCopyPrec]) {
    fs.cpSync(sourceAppDir, dir, { recursive: true })
  }

  const dirA = canonicalPath(path.join(session.dataDir, 'desktop-alpha'))
  const dirB = canonicalPath(path.join(session.dataDir, 'desktop-beta'))
  const poisonA = path.join(session.tempDir, 'poison-webview-a')
  const poisonB = path.join(session.tempDir, 'poison-webview-b')
  const sentinelA = createSentinelHome(session.rootDir, 'sentinel-desktop-a')
  const sentinelB = createSentinelHome(session.rootDir, 'sentinel-desktop-b')
  const [cdpA, cdpB, cdpEnv, cdpCli] = await reserveLoopbackPorts(4)
  for (const port of [cdpA, cdpB, cdpEnv, cdpCli]) session.trackPort(port)

  const procA = session.spawn(
    'desktop-alpha',
    path.join(appCopyA, APP_EXE_NAME),
    ['--instance', 'iso-alpha', '--data-dir', dirA, '--cdp-port', String(cdpA), '--fw-launched', '--fw-action', 'hide'],
    {
      cwd: appCopyA,
      env: session.isolatedEnv(
        {
          CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
          WEBVIEW2_USER_DATA_FOLDER: poisonA,
        },
        { sentinelOverride: sentinelA, preserveUserProfile: true },
      ),
    },
  )
  const procB = session.spawn(
    'desktop-beta',
    path.join(appCopyB, APP_EXE_NAME),
    ['--instance', 'iso-beta', '--data-dir', dirB, '--cdp-port', String(cdpB), '--fw-launched', '--fw-action', 'hide'],
    {
      cwd: appCopyB,
      env: session.isolatedEnv(
        {
          CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
          WEBVIEW2_USER_DATA_FOLDER: poisonB,
        },
        { sentinelOverride: sentinelB, preserveUserProfile: true },
      ),
    },
  )

  const [stateA, stateB] = await Promise.all([
    waitForDesktopReady(cdpA, procA, 'desktop-alpha'),
    waitForDesktopReady(cdpB, procB, 'desktop-beta'),
  ])
  for (const state of [stateA, stateB]) {
    session.trackPort(Number(new URL(state.endpoint.url).port))
    session.trackPort(Number(new URL(state.endpoint.imageBaseUrl).port))
  }

  assert(samePath(stateA.status.dataDir, path.join(dirA, 'data')), `desktop-alpha dataDir 不匹配：${stateA.status.dataDir}`)
  assert(samePath(stateB.status.dataDir, path.join(dirB, 'data')), `desktop-beta dataDir 不匹配：${stateB.status.dataDir}`)
  assert(stateA.endpoint.url !== stateB.endpoint.url, `双桌面实例后端端口冲突：${stateA.endpoint.url}`)
  assert(fs.existsSync(path.join(dirA, 'webview2')), 'desktop-alpha 缺少隔离 webview2/')
  assert(fs.existsSync(path.join(dirB, 'webview2')), 'desktop-beta 缺少隔离 webview2/')
  assert(fs.existsSync(path.join(dirA, 'single-instance.json')), 'desktop-alpha 缺少隔离 single-instance.json')
  assert(fs.existsSync(path.join(dirB, 'single-instance.json')), 'desktop-beta 缺少隔离 single-instance.json')
  assert(!fs.existsSync(poisonA) && !fs.existsSync(poisonB), '毒化 WEBVIEW2_USER_DATA_FOLDER 不应被创建')

  const treeA = processTree(procA.pid)
  const treeB = processTree(procB.pid)
  const visible = visibleHostWindowsForPids([...treeA, ...treeB].map((p) => p.pid))
  assert(visible.length === 0, `静默双桌面实例存在可见窗口：${JSON.stringify(visible)}`)
  log(`PASS desktop-dual-concurrent | cdpA=${cdpA} cdpB=${cdpB} visible=0`)

  await procA.stop()
  await procB.stop()

  // 检验桌面壳覆盖优先级：Env > launch.local.json，CLI > Env > launch.local.json
  const fileDir = canonicalPath(path.join(session.dataDir, 'desktop-from-file'))
  const envDir = canonicalPath(path.join(session.dataDir, 'desktop-from-env'))
  const cliDir = canonicalPath(path.join(session.dataDir, 'desktop-from-cli'))
  fs.writeFileSync(
    path.join(appCopyPrec, 'launch.local.json'),
    `${JSON.stringify({ instance: 'from-file', dataDir: fileDir }, null, 2)}\n`,
    'utf8',
  )

  const sentinelPrec = createSentinelHome(session.rootDir, 'sentinel-desktop-prec')
  const procEnv = session.spawn(
    'desktop-env-over-file',
    path.join(appCopyPrec, APP_EXE_NAME),
    ['--fw-launched', '--fw-action', 'hide'],
    {
      cwd: appCopyPrec,
      env: session.isolatedEnv(
        {
          CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
          CLIPBOARD_HISTORY_INSTANCE: 'from-env',
          CLIPBOARD_HISTORY_DATA_DIR: envDir,
          CLIPBOARD_HISTORY_CDP_PORT: String(cdpEnv),
        },
        { sentinelOverride: sentinelPrec, preserveUserProfile: true },
      ),
    },
  )
  const envState = await waitForDesktopReady(cdpEnv, procEnv, 'desktop-env-over-file')
  session.trackPort(Number(new URL(envState.endpoint.url).port))
  session.trackPort(Number(new URL(envState.endpoint.imageBaseUrl).port))
  assert(samePath(envState.status.dataDir, path.join(envDir, 'data')), `桌面 Env 未覆盖 launch.local.json：${envState.status.dataDir}`)
  assert(!fs.existsSync(fileDir), `被 Env 覆盖的 launch.local.json 目录不应被创建：${fileDir}`)
  await procEnv.stop()

  const envUnusedDir = canonicalPath(path.join(session.dataDir, 'desktop-env-unused'))
  const procCli = session.spawn(
    'desktop-cli-over-env',
    path.join(appCopyPrec, APP_EXE_NAME),
    ['--instance', 'from-cli', '--data-dir', cliDir, '--cdp-port', String(cdpCli), '--fw-launched', '--fw-action', 'hide'],
    {
      cwd: appCopyPrec,
      env: session.isolatedEnv(
        {
          CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
          CLIPBOARD_HISTORY_INSTANCE: 'from-env',
          CLIPBOARD_HISTORY_DATA_DIR: envUnusedDir,
          CLIPBOARD_HISTORY_CDP_PORT: String(cdpEnv),
        },
        { sentinelOverride: sentinelPrec, preserveUserProfile: true },
      ),
    },
  )
  const cliState = await waitForDesktopReady(cdpCli, procCli, 'desktop-cli-over-env')
  session.trackPort(Number(new URL(cliState.endpoint.url).port))
  session.trackPort(Number(new URL(cliState.endpoint.imageBaseUrl).port))
  assert(samePath(cliState.status.dataDir, path.join(cliDir, 'data')), `桌面 CLI 未覆盖 Env：${cliState.status.dataDir}`)
  assert(!fs.existsSync(envUnusedDir) && !fs.existsSync(fileDir), '被 CLI 覆盖的 Env / 文件目录不应被创建')
  assert(isWithin(cliDir, path.join(cliDir, 'single-instance.json')), 'CLI 隔离目录校验失败')
  await procCli.stop()
  log('PASS desktop-precedence | CLI > Env > launch.local.json')

  assertSentinelClean(sentinelA, 'desktop-alpha')
  assertSentinelClean(sentinelB, 'desktop-beta')
  assertSentinelClean(sentinelPrec, 'desktop-precedence')
  log('PASS desktop-sentinel-clean | HOME/XDG/APPDATA/LOCALAPPDATA empty')
}

async function main(argv) {
  const options = parseArgs(argv)
  if (options.help) {
    process.stdout.write(HELP_TEXT)
    return 0
  }

  const session = createSession('ch-verify-isolation', { repoRoot: REPO_ROOT })
  let keepOnFailure = false
  try {
    const backendExe = await ensureBackendBinary(REPO_ROOT, {
      explicitBin: options.backendExe,
      log,
    })
    log(`backend=${backendExe}`)
    await verifySidecarIsolation(session, backendExe)

    if (!options.sidecarOnly) {
      const appDir = resolveAppDir(options)
      log(`appDir=${appDir}`)
      await verifyDesktopIsolation(session, appDir)
    }

    await session.stopAll()
    await session.assertTrackedPortsClosed()

    if (IS_WINDOWS) {
      await waitForCondition(
        '隔离会话残留进程清零',
        () => processesMentioning(session.rootDir).length === 0,
        { timeoutMs: 15_000, intervalMs: 250 },
      )
    }

    session.assertSentinelClean('verify-isolation')
    session.assertWorkspaceClean('verify-isolation')
    log(`ALL PASS | verify-isolation | session=${session.id}`)
    return 0
  } catch (error) {
    keepOnFailure = true
    process.stderr.write(`[verify-isolation] FAIL：${String(error?.message || error)}\n`)
    process.stderr.write(`[verify-isolation] 调试日志目录：${session.logsDir}\n`)
    return 1
  } finally {
    await session.close({ keepDir: keepOnFailure, verifyPorts: false })
  }
}

const isDirectRun =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectRun) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code
    })
    .catch((error) => {
      process.stderr.write(`[verify-isolation] ${String(error?.message || error)}\n`)
      process.exitCode = 2
    })
}

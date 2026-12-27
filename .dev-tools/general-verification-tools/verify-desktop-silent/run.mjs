#!/usr/bin/env node
/**
 * 完整静默实机档验证原子：通过仓内自隔离会话（localinst）启动隔离装配副本，
 * 用原生 CDP 校验 WebView2 页面、backend-rs 侧车、隔离数据落点与无可见窗口，
 * 并硬核验进程树退出、端口关闭、哨兵用户主目录全空与源码零污染。
 * 纯 Node ESM，零第三方依赖。
 *
 * 用法：node run.mjs [--app-dir <dir>] [--build-if-missing] [--help]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import {
  attachPageTarget,
  captureScreenshot,
  collectDiagnostics,
  createSession,
  evaluate,
  fetchJson,
  isWithin,
  listPageTargets,
  processTree,
  processesMentioning,
  reload,
  reserveLoopbackPort,
  samePath,
  visibleHostWindowsForPids,
  waitForCondition,
} from '../../common/node-cdp/index.mjs'
import {
  isPathInside,
  listProcesses,
} from '../../common/node-app/process-probe.mjs'
import {
  assertRepoRoot,
  isDirectory,
  isFile,
  runPnpm,
  writeReport,
} from '../../common/node-app/runtime.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const IS_WINDOWS = process.platform === 'win32'
const APP_EXE = 'clipboard-history-app.exe'
const BACKEND_EXE = 'clipboard-history-backend.exe'
const STAGE_CANDIDATES = [
  path.join('dist-app', 'v5-windows', 'package'),
  path.join('dist-app', 'v5-windows-dev', 'package'),
]
const SOURCE_WATCH_PATHS = [
  'src',
  path.join('src-tauri', 'src'),
  path.join('backend-rs', 'src'),
  path.join('backend-rs', 'Cargo.toml'),
  path.join('src-tauri', 'Cargo.toml'),
]
const APP_PAGE_URL_PREFIXES = ['http://tauri.localhost', 'http://127.0.0.1']

const USAGE = `用法：node run.mjs [选项]

选项：
  --app-dir <dir>     指定装配包目录（package 本体或其上一级 stage 目录）
  --build-if-missing  兼容选项：未显式指定 --app-dir 时，缺失或陈旧都会自动构建
  -h, --help          显示本帮助

流程：
  1. 未显式指定 --app-dir 时，比较 release/dev 候选装配包关键二进制的修改时间：
     优先选用不陈旧于源码的最新一份；全部缺失或均已陈旧时自动构建开发态装配包；
  2. 在 localinst 临时隔离会话内复制应用包，通过 CLI 参数（--instance / --data-dir / --cdp-port / --fw-launched --fw-action hide）静默启动；
  3. 用原生 CDP 与 Win32 探针校验 WebView2、backend-rs 侧车、数据落点、single-instance.json 收口与无可见窗口；
  4. 停机后硬核验进程树退出、全部端口关闭、哨兵用户主目录全空与源码仓零污染。

退出码：全部通过 0，验证失败 1，参数或环境错误 2。`

class VerificationError extends Error {}

const TOPBAR_READY_EXPRESSION = `(() => {
  const topbar = document.querySelector('[data-area="topbar"]')
  const clipboardButton = document.querySelector('[aria-label="剪贴板历史"]')
  return !!topbar && clipboardButton instanceof HTMLButtonElement && !clipboardButton.disabled
})()`

export function parseArgs(argv) {
  const options = { appDir: '', buildIfMissing: false, help: false }
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--build-if-missing') {
      options.buildIfMissing = true
      continue
    }
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    if (token === '--app-dir') {
      const value = argv[index + 1]
      if (value === undefined || value.startsWith('--')) throw new VerificationError('--app-dir 缺少取值')
      options.appDir = value
      index += 1
      continue
    }
    throw new VerificationError(`未知参数：${token}`)
  }
  return options
}

export function isAppPageUrl(url) {
  return APP_PAGE_URL_PREFIXES.some((prefix) => String(url || '').startsWith(prefix))
}

export function extractUserDataDir(commandLine) {
  const text = String(commandLine || '')
  const quotedWhole = /(?:^|\s)"--user-data-dir=([^"]+)"(?=\s|$)/i.exec(text)
  if (quotedWhole) return quotedWhole[1].replace(/^\\\\\?\\/, '')
  const quotedValue = /(?:^|\s)--user-data-dir="([^"]+)"(?=\s|$)/i.exec(text)
  if (quotedValue) return quotedValue[1].replace(/^\\\\\?\\/, '')
  const bare = /(?:^|\s)--user-data-dir=(\S+)/i.exec(text)
  if (bare) return bare[1].replace(/^"+|"+$/g, '').replace(/^\\\\\?\\/, '')
  return ''
}

/**
 * 规范化装配目录：允许传入 package 本体或它的上一级 stage 目录。
 */
export function normalizeAppDir(root, candidate) {
  const resolved = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(root, candidate)
  const nested = path.join(resolved, 'package')
  if (isFile(path.join(nested, APP_EXE))) return nested
  if (isFile(path.join(resolved, APP_EXE))) return resolved
  return null
}

function latestSourceMtimeMs(root) {
  let latest = 0
  const stack = SOURCE_WATCH_PATHS.map((relative) => path.join(root, relative))
  while (stack.length) {
    const current = stack.pop()
    let stat
    try {
      stat = fs.statSync(current)
    } catch {
      continue
    }
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(current)) stack.push(path.join(current, entry))
      continue
    }
    if (stat.isFile()) latest = Math.max(latest, stat.mtimeMs)
  }
  return latest
}

function appDirBuildInfo(appDir) {
  let oldest = Number.POSITIVE_INFINITY
  for (const name of [APP_EXE, BACKEND_EXE]) {
    let stat
    try {
      stat = fs.statSync(path.join(appDir, name))
    } catch {
      return null
    }
    if (!stat.isFile()) return null
    oldest = Math.min(oldest, stat.mtimeMs)
  }
  return Number.isFinite(oldest) ? { builtAt: oldest } : null
}

function collectCandidates(root) {
  return STAGE_CANDIDATES
    .map((relative) => normalizeAppDir(root, relative))
    .filter(Boolean)
    .map((appDir) => ({ appDir, info: appDirBuildInfo(appDir) }))
    .filter((candidate) => candidate.info !== null)
}

function resolveFreshAppDir(root) {
  const sourceMtime = latestSourceMtimeMs(root)
  const fresh = collectCandidates(root).filter((candidate) => candidate.info.builtAt >= sourceMtime)
  fresh.sort((left, right) => right.info.builtAt - left.info.builtAt)
  return fresh.length > 0 ? fresh[0].appDir : null
}

function newestValidAppDir(root) {
  const candidates = collectCandidates(root)
  candidates.sort((left, right) => right.info.builtAt - left.info.builtAt)
  return candidates.length > 0 ? candidates[0].appDir : null
}

function resolveExplicitAppDir(root, explicit) {
  const appDir = normalizeAppDir(root, explicit)
  if (!appDir) throw new VerificationError(`--app-dir 未找到 ${APP_EXE}：${explicit}`)
  return appDir
}

function detectChannel(appDir) {
  const segments = appDir.replaceAll('\\', '/').toLowerCase().split('/')
  if (segments.includes('v5-windows-dev')) return 'dev'
  if (segments.includes('v5-windows')) return 'release'
  return 'custom'
}

function printChecks(checks) {
  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} | ${check.name}${check.detail ? ` | ${check.detail}` : ''}`)
  }
}

function expect(checks, name, condition, detail = '') {
  const ok = Boolean(condition)
  checks.push({ name, ok, detail })
  if (!ok) throw new VerificationError(`${name}${detail ? `：${detail}` : ''}`)
}

async function readShellState(connection) {
  return await evaluate(
    connection,
    `(async () => {
      const invoke = window.__TAURI_INTERNALS__.invoke
      const status = await invoke('data_dir_status')
      const endpoint = await invoke('backend_endpoint')
      return {
        status,
        endpoint: {
          mode: endpoint.mode,
          transport: endpoint.transport,
          url: endpoint.url,
          imageBaseUrl: endpoint.imageBaseUrl,
          protocolVersion: endpoint.protocolVersion,
        },
      }
    })()`,
  )
}

async function sampleVisibleWindows(appPid) {
  const samples = []
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const tree = processTree(appPid)
    const visible = visibleHostWindowsForPids(tree.map((item) => item.pid))
    samples.push(visible)
    if (visible.length) return samples
    await delay(250)
  }
  return samples
}

function buildReport({ ok, error, checks, cdpPort, sessionId, instance, appDir, channel, dataDir, startedAt, diagnostics, shellState, appPid, backendPid, windowSamples, screenshot }) {
  return {
    tool: 'verify-desktop-silent',
    ok,
    error: error ? String(error.message || error) : null,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    sessionId,
    instance,
    channel,
    appDir,
    cdpPort,
    dataDir,
    appPid: appPid ?? null,
    backendPid: backendPid ?? null,
    shellState: shellState ?? null,
    visibleWindowSamples: windowSamples ?? [],
    screenshot: screenshot ?? null,
    checks,
    consoleErrors: diagnostics ? diagnostics.consoleErrors : [],
    pageErrors: diagnostics ? diagnostics.pageErrors : [],
  }
}

async function runVerification(options) {
  if (!IS_WINDOWS) throw new VerificationError('静默隐藏窗口验收只支持 Windows 平台')
  const startedAt = Date.now()
  const root = assertRepoRoot(DEFAULT_ROOT)

  let sourceAppDir = null
  let autoBuilt = false
  if (options.appDir) {
    sourceAppDir = resolveExplicitAppDir(root, options.appDir)
  } else {
    sourceAppDir = resolveFreshAppDir(root)
    if (!sourceAppDir) {
      console.log('[verify-desktop-silent] 候选装配包缺失或已陈旧于源码，开始构建：pnpm run build:app:dev')
      const build = await runPnpm(root, ['run', 'build:app:dev'])
      if (build.code !== 0) throw new VerificationError(`pnpm run build:app:dev 失败（exit=${build.code}）`)
      autoBuilt = true
      sourceAppDir = resolveFreshAppDir(root) || newestValidAppDir(root)
    }
  }
  if (!sourceAppDir) {
    throw new VerificationError(`未找到可用装配包，且自动构建后仍未产出（候选：${STAGE_CANDIDATES.join(' | ')}）`)
  }
  if (!isFile(path.join(sourceAppDir, BACKEND_EXE))) {
    throw new VerificationError(`装配包缺少 backend sidecar：${path.join(sourceAppDir, BACKEND_EXE)}`)
  }

  const channel = detectChannel(sourceAppDir)
  console.log(`[verify-desktop-silent] channel=${channel} app=${sourceAppDir}${autoBuilt ? ' (auto-built)' : ''}`)

  const session = createSession('ch-desktop-silent', { repoRoot: root })
  const instance = `silent-${process.pid}-${Date.now().toString(36)}`
  const runDir = path.join(session.tempDir, 'desktop-app')
  const targetExe = path.join(runDir, APP_EXE)
  const expectedDataDir = path.join(session.dataDir, 'data')
  const expectedWebviewDir = path.join(session.dataDir, 'webview2')
  const poisonWebviewDir = path.join(session.tempDir, 'poison-webview2-env')
  const checks = []

  let cdpPort = null
  let connection = null
  let diagnostics = null
  let appPid = null
  let backendPid = null
  let shellState = null
  let windowSamples = []
  let screenshot = null
  let keepOnFailure = false

  try {
    fs.cpSync(sourceAppDir, runDir, { recursive: true })
    cdpPort = session.trackPort(await reserveLoopbackPort())

    const desktopProc = session.spawn(
      'desktop-silent',
      targetExe,
      [
        '--instance',
        instance,
        '--data-dir',
        session.dataDir,
        '--cdp-port',
        String(cdpPort),
        '--fw-launched',
        '--fw-action',
        'hide',
      ],
      {
        cwd: runDir,
        env: session.isolatedEnv(
          {
            CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1',
            WEBVIEW2_USER_DATA_FOLDER: poisonWebviewDir,
          },
          { preserveUserProfile: true },
        ),
      },
    )
    appPid = desktopProc.pid

    const cdpUrl = `http://127.0.0.1:${cdpPort}`
    await waitForCondition(
      'WebView2 CDP /json/version',
      async () => {
        if (desktopProc.exited()) {
          throw new VerificationError(`桌面进程提前退出：\n${desktopProc.stderr() || desktopProc.stdout()}`)
        }
        try {
          return await fetchJson(`${cdpUrl}/json/version`, { timeoutMs: 3_000 })
        } catch {
          return null
        }
      },
      { timeoutMs: 60_000, intervalMs: 250 },
    )
    expect(checks, 'WebView2 CDP /json/version 就绪', true, `port=${cdpPort}`)

    const pageTarget = await waitForCondition(
      'WebView2 页面目标',
      async () => {
        if (desktopProc.exited()) {
          throw new VerificationError(`桌面进程提前退出：\n${desktopProc.stderr() || desktopProc.stdout()}`)
        }
        try {
          const targets = await listPageTargets(cdpPort, { timeoutMs: 3_000 })
          return targets.find((target) => isAppPageUrl(target.url)) || null
        } catch {
          return null
        }
      },
      { timeoutMs: 60_000, intervalMs: 250 },
    )
    expect(checks, 'WebView2 页面目标命中', true, pageTarget.url)

    connection = await attachPageTarget(pageTarget)
    await waitForCondition(
      '首次页面加载完成',
      async () => {
        const ok = await evaluate(connection, "location.href !== 'about:blank' && document.readyState === 'complete'")
        return ok === true
      },
      { timeoutMs: 30_000, intervalMs: 150 },
    )
    diagnostics = collectDiagnostics(connection)
    await reload(connection)
    await waitForCondition(
      'WebView2 页面就绪',
      async () => (await evaluate(connection, TOPBAR_READY_EXPRESSION)) === true,
      { timeoutMs: 30_000, intervalMs: 150 },
    )
    expect(checks, 'Tauri WebView2 页面挂载并连上 backend-rs', true)
    expect(
      checks,
      'window.__TAURI_INTERNALS__ 存在',
      (await evaluate(connection, 'typeof window.__TAURI_INTERNALS__')) === 'object',
    )
    expect(
      checks,
      '页面无启动失败提示',
      !(await evaluate(connection, "document.body.innerText.includes('剪贴板历史启动失败')")),
    )
    await waitForCondition(
      '剪贴板空态渲染',
      async () => (await evaluate(connection, "document.body.innerText.includes('剪贴板历史为空')")) === true,
      { timeoutMs: 20_000, intervalMs: 150 },
    )
    expect(checks, '剪贴板空态渲染', true)

    shellState = await readShellState(connection)
    expect(
      checks,
      '应用数据目录严格落在隔离 data 目录',
      Boolean(shellState?.status?.dataDir) && samePath(shellState.status.dataDir, expectedDataDir),
      String(shellState?.status?.dataDir || ''),
    )
    expect(checks, 'backend-rs 数据文件已写入隔离目录', fs.existsSync(path.join(expectedDataDir, '_meta.json')))
    expect(checks, 'WebView2 用户数据落在隔离目录', isDirectory(expectedWebviewDir), expectedWebviewDir)
    expect(checks, '未创建被外部 WEBVIEW2_USER_DATA_FOLDER 污染的目录', !fs.existsSync(poisonWebviewDir), poisonWebviewDir)

    const singleInstancePath = path.join(session.dataDir, 'single-instance.json')
    await waitForCondition(
      'single-instance.json 收口于隔离数据目录',
      () => fs.existsSync(singleInstancePath),
      { timeoutMs: 10_000, intervalMs: 150 },
    )
    expect(
      checks,
      '单实例状态收口在实例根目录内',
      isWithin(session.dataDir, singleInstancePath),
      singleInstancePath,
    )

    expect(
      checks,
      '后台端点为本机直连通道',
      shellState?.endpoint?.mode === 'direct'
        && shellState?.endpoint?.transport === 'local-websocket'
        && /^ws:\/\/127\.0\.0\.1:\d+$/.test(String(shellState?.endpoint?.url || ''))
        && /^http:\/\/127\.0\.0\.1:\d+\/images$/.test(String(shellState?.endpoint?.imageBaseUrl || '')),
      String(shellState?.endpoint?.url || ''),
    )
    session.trackPort(Number(new URL(shellState.endpoint.url).port))
    session.trackPort(Number(new URL(shellState.endpoint.imageBaseUrl).port))

    const tree = await waitForCondition(
      'backend-rs 侧车随桌面客户端运行',
      () => {
        const currentTree = processTree(appPid)
        const hasBackend = currentTree.some((item) => item.name.toLowerCase() === BACKEND_EXE.toLowerCase())
        return hasBackend ? currentTree : null
      },
      { timeoutMs: 15_000, intervalMs: 200 },
    )
    const appRow = tree.find((item) => item.pid === appPid)
    const backendRow = tree.find((item) => item.name.toLowerCase() === BACKEND_EXE.toLowerCase())
    backendPid = backendRow ? backendRow.pid : null

    expect(
      checks,
      '桌面客户端从隔离副本启动',
      Boolean(appRow?.executablePath) && isPathInside(appRow.executablePath, runDir),
      appRow?.executablePath || '',
    )
    expect(
      checks,
      'backend-rs 侧车从隔离副本启动',
      Boolean(backendRow?.executablePath) && isPathInside(backendRow.executablePath, runDir),
      backendRow?.executablePath || '',
    )
    expect(
      checks,
      '进程树未从源码仓启动可执行文件',
      tree.every((item) => !item.executablePath || !isPathInside(item.executablePath, root)),
      tree.filter((item) => item.executablePath && isPathInside(item.executablePath, root)).map((item) => item.name).join(', '),
    )

    const allWebviewProcs = listProcesses().filter((item) => item.name.toLowerCase() === 'msedgewebview2.exe')
    const isolatedWebviewDirs = allWebviewProcs
      .map((item) => extractUserDataDir(item.commandLine))
      .filter((dir) => dir && isPathInside(dir, expectedWebviewDir))
    const poisonedWebviewDirs = allWebviewProcs
      .map((item) => extractUserDataDir(item.commandLine))
      .filter((dir) => dir && isPathInside(dir, poisonWebviewDir))
    expect(
      checks,
      'msedgewebview2.exe 使用隔离 webview2 目录',
      isolatedWebviewDirs.length > 0 && poisonedWebviewDirs.length === 0,
      `isolated=${isolatedWebviewDirs.length} poisoned=${poisonedWebviewDirs.length}`,
    )

    console.log(`[verify-desktop-silent] tree=${tree.map((item) => `${item.name}:${item.pid}`).join(', ')}`)
    windowSamples = await sampleVisibleWindows(appPid)
    const visible = windowSamples.flat()
    expect(checks, '目标进程不存在可见顶层窗口', visible.length === 0, JSON.stringify(visible))

    expect(checks, '0 console error', diagnostics.consoleErrors.length === 0, JSON.stringify(diagnostics.consoleErrors))
    expect(checks, '0 uncaught pageerror', diagnostics.pageErrors.length === 0, JSON.stringify(diagnostics.pageErrors))

    try {
      const bytes = await captureScreenshot(connection, path.join(session.evidenceDir, 'desktop-silent.png'))
      screenshot = { file: 'desktop-silent.png', ok: bytes > 0, bytes }
    } catch (screenshotError) {
      screenshot = { file: 'desktop-silent.png', ok: false, bytes: 0, error: String(screenshotError?.message || screenshotError) }
    }

    const consoleErrorsCopy = diagnostics.consoleErrors.slice()
    const pageErrorsCopy = diagnostics.pageErrors.slice()
    diagnostics.dispose()
    diagnostics = null
    connection.close()
    connection = null

    await session.stopAll()
    await session.assertTrackedPortsClosed()

    await waitForCondition(
      '静默桌面残留进程清零',
      () => processesMentioning(runDir).length === 0 && processesMentioning(session.dataDir).length === 0,
      { timeoutMs: 15_000, intervalMs: 250 },
    )
    session.assertSentinelClean('verify-desktop-silent')
    session.assertWorkspaceClean('verify-desktop-silent')

    checks.push({ name: '进程树退出', ok: true, detail: `appPid=${appPid} backendPid=${backendPid}` })
    checks.push({ name: '全部跟踪端口关闭', ok: true, detail: `cdp=${cdpPort}` })
    checks.push({ name: '哨兵用户主目录零越界', ok: true, detail: 'HOME/XDG/APPDATA/LOCALAPPDATA empty' })
    checks.push({ name: '源码仓零污染', ok: true, detail: 'git status 前后一致' })

    const report = buildReport({
      ok: true,
      error: null,
      checks,
      cdpPort,
      sessionId: session.id,
      instance,
      appDir: sourceAppDir,
      channel,
      dataDir: session.dataDir,
      startedAt,
      diagnostics: { consoleErrors: consoleErrorsCopy, pageErrors: pageErrorsCopy },
      shellState,
      appPid,
      backendPid,
      windowSamples,
      screenshot,
    })
    writeReport(session.evidenceDir, 'desktop-silent-report.json', report)
    printChecks(checks)
    console.log(`[verify-desktop-silent] ALL PASS | channel=${channel} session=${session.id}`)
  } catch (error) {
    keepOnFailure = true
    let pageSnapshot = null
    if (connection) {
      try {
        pageSnapshot = await evaluate(connection, `(() => ({
          text: document.body.innerText.slice(0, 4000),
          dialogs: document.querySelectorAll('[role="dialog"]').length,
        }))()`)
        console.error(`[verify-desktop-silent] 页面快照：${JSON.stringify(pageSnapshot)}`)
      } catch {
        // 页面可能已关闭。
      }
    }
    const report = buildReport({
      ok: false,
      error,
      checks,
      cdpPort,
      sessionId: session.id,
      instance,
      appDir: sourceAppDir,
      channel,
      dataDir: session.dataDir,
      startedAt,
      diagnostics,
      shellState,
      appPid,
      backendPid,
      windowSamples,
      screenshot,
    })
    report.pageSnapshot = pageSnapshot
    try {
      const reportPath = writeReport(session.evidenceDir, 'desktop-silent-report.json', report)
      console.error(`[verify-desktop-silent] 留证报告：${reportPath}`)
    } catch (writeError) {
      console.error(`[verify-desktop-silent] 证据写入失败：${writeError.message}`)
    }
    printChecks(checks)
    throw error
  } finally {
    diagnostics?.dispose()
    connection?.close()
    await session.close({ keepDir: keepOnFailure, verifyPorts: false })
  }
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[verify-desktop-silent] 参数错误：${error.message}`)
    console.error(USAGE)
    process.exitCode = 2
    return
  }
  if (options.help) {
    console.log(USAGE)
    return
  }

  try {
    await runVerification(options)
  } catch (error) {
    console.error(`[verify-desktop-silent] ${error instanceof Error ? error.message : String(error)}`)
    if (process.exitCode !== 1) process.exitCode = error instanceof VerificationError ? 1 : 2
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === SCRIPT_PATH
if (invokedDirectly) await main()

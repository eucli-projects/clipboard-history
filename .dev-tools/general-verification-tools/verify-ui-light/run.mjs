#!/usr/bin/env node
/**
 * 轻量前端档验证原子：通过仓内自隔离会话（localinst）拉起真实 backend-rs + Vite，
 * 用原生 CDP 无头浏览器直连真实后台执行界面核心链路，并硬核验端口关闭、哨兵主目录零越界与源码零污染。
 * 纯 Node ESM，零第三方依赖。
 *
 * 用法：node run.mjs [--skip-build] [--help]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import {
  createSession,
  reserveLoopbackPort,
  samePath,
  waitForCondition,
} from '../../common/node-cdp/index.mjs'
import {
  clickButtonByText,
  clickSelector,
  enableDiagnostics,
  evaluate,
  launchBrowser,
  navigate,
  setInputValue,
  waitForExpression,
} from '../../common/node-app/cdp.mjs'
import { BackendBinaryError, ensureBackendBinary } from '../../common/node-app/backend-binary.mjs'
import { assertRepoRoot, writeReport } from '../../common/node-app/runtime.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SCRIPT_DIR = path.dirname(SCRIPT_PATH)
const DEFAULT_ROOT = path.resolve(SCRIPT_DIR, '..', '..', '..')
const HARNESS_SCRIPT = path.join(DEFAULT_ROOT, 'scripts', 'dev-web-harness.mjs')
const FOLDER_NAME = '验证收藏夹'
const ITEM_TITLE = '验证条目'
const ITEM_CONTENT = '剪贴板双模沙箱验证内容'
const SEARCH_QUERY = '双模沙箱'
const WS_FOLDER_NAME = 'WS验证收藏夹'
const WS_ITEM_TITLE = 'WS验证条目'
const WS_ITEM_CONTENT = 'WebSocket 直连验证内容'
const DEV_ENDPOINT_PROBE_TIMEOUT_MS = 3_000

const USAGE = `用法：node run.mjs [选项]

选项：
  --skip-build  缺少 backend-rs 可执行文件时不自动构建，直接失败
  -h, --help    显示本帮助

流程：
  1. 确保 backend-rs 可执行文件存在（优先复用已装配/预编译未陈旧侧车，缺失时运行 pnpm run build:backend）；
  2. 在 localinst 临时隔离会话内拉起 dev-web-harness（backend-rs + Vite）并执行原生 CDP 浏览器验证；
  3. 硬核验端口关闭、哨兵用户主目录全空与 Git 工作区前后一致。

退出码：全部通过 0，验证失败 1，参数或环境错误 2。`

class VerificationError extends Error {}

const TOPBAR_READY_EXPRESSION = `(() => {
  const topbar = document.querySelector('[data-area="topbar"]')
  const clipboardButton = document.querySelector('[aria-label="剪贴板历史"]')
  return !!topbar && clipboardButton instanceof HTMLButtonElement && !clipboardButton.disabled
})()`

const EMPTY_CLIPBOARD_EXPRESSION = "document.body.innerText.includes('剪贴板历史为空')"

export function parseArgs(argv) {
  const options = { skipBuild: false, help: false }
  for (const token of argv) {
    if (token === '--skip-build') {
      options.skipBuild = true
      continue
    }
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    throw new VerificationError(`未知参数：${token}`)
  }
  return options
}

async function ensureBackend(root, options) {
  try {
    return await ensureBackendBinary(root, {
      skipBuild: options.skipBuild,
      log: (line) => console.log(`[verify-ui-light] ${line}`),
    })
  } catch (error) {
    if (error instanceof BackendBinaryError) throw new VerificationError(error.message)
    throw error
  }
}

function printChecks(checks) {
  for (const check of checks) {
    console.log(`${check.ok ? 'PASS' : 'FAIL'} | ${check.name}${check.detail ? ` | ${check.detail}` : ''}`)
  }
}

async function waitForDevEndpoint(webPort, harnessProc, { probeTimeoutMs = DEV_ENDPOINT_PROBE_TIMEOUT_MS } = {}) {
  return await waitForCondition(
    'dev-web-harness 开发端点就绪',
    async () => {
      if (harnessProc.exited()) {
        throw new VerificationError(
          `dev-web-harness 提前退出（code=${harnessProc.exitInfo()?.code}）：\n${harnessProc.stderr() || harnessProc.stdout()}`,
        )
      }
      try {
        const response = await fetch(`http://127.0.0.1:${webPort}/__clipboard_history_dev_endpoint`, {
          cache: 'no-store',
          signal: AbortSignal.timeout(probeTimeoutMs),
        })
        if (!response.ok) return null
        const payload = await response.json()
        const url = String(payload?.url || '')
        const token = String(payload?.token || '')
        const imageBaseUrl = String(payload?.imageBaseUrl || '')
        const dataDir = String(payload?.dataDir || '')
        if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url)) return null
        if (!/^http:\/\/127\.0\.0\.1:\d+\/images$/.test(imageBaseUrl)) return null
        if (!token || !dataDir) return null
        return { url, token, imageBaseUrl, dataDir }
      } catch {
        return null
      }
    },
    { timeoutMs: 60_000, intervalMs: 150 },
  )
}

class RpcClient {
  static async connect(url, token, { timeoutMs = 10_000 } = {}) {
    const socket = new WebSocket(`${url}?token=${encodeURIComponent(token)}`)
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new VerificationError('后台 WebSocket 连接超时')), timeoutMs)
      socket.addEventListener('open', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
      socket.addEventListener('error', () => {
        clearTimeout(timer)
        reject(new VerificationError('后台 WebSocket 连接失败'))
      }, { once: true })
    })
    return new RpcClient(socket)
  }

  constructor(socket) {
    this.socket = socket
    this.sequence = 0
    this.pending = new Map()
    socket.addEventListener('message', (event) => {
      let frame
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (frame?.type !== 'response') return
      const entry = this.pending.get(String(frame.id || ''))
      if (!entry) return
      this.pending.delete(entry.id)
      clearTimeout(entry.timer)
      if (frame.ok) entry.resolve(frame.result)
      else entry.reject(new VerificationError(String(frame.error?.message || '后台请求失败')))
    })
    socket.addEventListener('close', () => this.rejectAll(new VerificationError('后台 WebSocket 已关闭')))
  }

  request(method, params = {}, { timeoutMs = 15_000 } = {}) {
    const id = `verify-ui-light-${Date.now()}-${++this.sequence}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new VerificationError(`后台请求超时：${method}`))
      }, timeoutMs)
      this.pending.set(id, { id, resolve, reject, timer })
      this.socket.send(JSON.stringify({ id, type: 'request', method, params }))
    })
  }

  rejectAll(error) {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }

  close() {
    try {
      this.socket.close()
    } catch {
      // 已关闭。
    }
  }
}

function expect(checks, name, condition, detail = '') {
  const ok = Boolean(condition)
  checks.push({ name, ok, detail })
  if (!ok) throw new VerificationError(`${name}${detail ? `：${detail}` : ''}`)
}

async function waitForRpcSetting(rpc, expected, { timeoutMs = 10_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const snapshot = await rpc.request('clipboardHistory.state.load')
    if (snapshot?.settings?.autoMonitor === expected) return snapshot
    await delay(120)
  }
  throw new VerificationError(`设置未在 ${timeoutMs}ms 内变为 autoMonitor=${expected}`)
}

function buildReport({ ok, error, checks, endpoint, webPort, sessionId, dataDir, startedAt, diagnostics }) {
  return {
    tool: 'verify-ui-light',
    ok,
    error: error ? String(error.message || error) : null,
    startedAt: new Date(startedAt).toISOString(),
    durationMs: Date.now() - startedAt,
    sessionId,
    webPort,
    dataDir,
    endpoint: endpoint
      ? { url: endpoint.url, imageBaseUrl: endpoint.imageBaseUrl, dataDir: endpoint.dataDir, token: '[redacted]' }
      : null,
    checks,
    consoleErrors: diagnostics ? diagnostics.consoleErrors : [],
    pageErrors: diagnostics ? diagnostics.pageErrors : [],
  }
}

async function runVerification(options) {
  const startedAt = Date.now()
  const root = assertRepoRoot(DEFAULT_ROOT)
  const backendBin = await ensureBackend(root, options)
  console.log(`[verify-ui-light] backend=${backendBin}`)

  const session = createSession('ch-ui-light', { repoRoot: root })
  const checks = []
  let webPort = null
  let endpoint = null
  let diagnostics = null
  let browser = null
  let connection = null
  let rpc = null
  let keepOnFailure = false

  try {
    webPort = session.trackPort(await reserveLoopbackPort())
    const harnessProc = session.spawn(
      'dev-web-harness',
      process.execPath,
      [
        HARNESS_SCRIPT,
        '--web-port',
        String(webPort),
        '--data-dir',
        session.dataDir,
        '--temp-dir',
        session.tempDir,
        '--backend-bin',
        backendBin,
      ],
      {
        cwd: root,
        env: session.isolatedEnv({ CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1' }),
      },
    )

    endpoint = await waitForDevEndpoint(webPort, harnessProc)
    session.trackPort(Number(new URL(endpoint.url).port))
    session.trackPort(Number(new URL(endpoint.imageBaseUrl).port))
    expect(checks, '开发端点数据目录等于隔离 data 目录', samePath(endpoint.dataDir, session.dataDir), endpoint.dataDir)
    expect(
      checks,
      'backend-rs 已在隔离目录写入数据',
      fs.existsSync(path.join(session.dataDir, '_meta.json')),
      path.join(session.dataDir, '_meta.json'),
    )

    browser = await launchBrowser({ userDataDir: path.join(session.tempDir, 'ui-light-browser-profile') })
    connection = await browser.openBlankPage()
    diagnostics = await enableDiagnostics(connection)
    await navigate(connection, `http://127.0.0.1:${webPort}/`)
    await waitForExpression(connection, TOPBAR_READY_EXPRESSION, { label: '页面挂载并连上 backend-rs', timeoutMs: 30_000 })
    expect(checks, '页面无启动失败提示', !(await evaluate(connection, "document.body.innerText.includes('剪贴板历史启动失败')")))
    await waitForExpression(connection, EMPTY_CLIPBOARD_EXPRESSION, { label: '剪贴板空态渲染' })
    expect(checks, '剪贴板空态渲染', true)

    await clickSelector(connection, '[aria-label="收藏夹"]')
    await waitForExpression(connection, "document.body.innerText.includes('新建收藏夹')", { label: '收藏夹视图切换' })
    expect(checks, '视图切换到收藏夹', true)

    await clickButtonByText(connection, '新建收藏夹')
    await waitForExpression(connection, 'document.querySelector(\'input[placeholder="输入收藏夹名称"]\') !== null', {
      label: '新建收藏夹对话框',
    })
    await setInputValue(connection, 'input[placeholder="输入收藏夹名称"]', FOLDER_NAME)
    await clickButtonByText(connection, '创建')
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(FOLDER_NAME)})`, {
      label: '收藏夹出现在界面',
    })
    expect(checks, '通过真实界面新建收藏夹', true)

    await clickButtonByText(connection, '新建条目')
    await waitForExpression(
      connection,
      'document.querySelector(\'textarea[placeholder="输入文本，或直接 Ctrl+V 粘贴图片"]\') !== null',
      { label: '新建条目对话框' },
    )
    await setInputValue(connection, 'input[placeholder="标题（可选）"]', ITEM_TITLE)
    await setInputValue(connection, 'textarea[placeholder="输入文本，或直接 Ctrl+V 粘贴图片"]', ITEM_CONTENT)
    await clickButtonByText(connection, '添加')
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(ITEM_TITLE)})`, {
      label: '条目出现在界面',
    })
    expect(checks, '通过真实界面新建条目', true)

    await setInputValue(connection, 'input[placeholder^="当前收藏夹内搜索"]', SEARCH_QUERY)
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(ITEM_CONTENT)})`, {
      label: '检索过滤命中条目',
    })
    expect(checks, '检索过滤命中真实条目', true)
    await setInputValue(connection, 'input[placeholder^="当前收藏夹内搜索"]', '')
    await waitForExpression(connection, `document.body.innerText.includes(${JSON.stringify(FOLDER_NAME)})`, {
      label: '清空检索恢复列表',
    })

    const settingsClicked = await clickSelector(connection, '[aria-label="设置"]')
    expect(checks, '设置按钮命中', settingsClicked)
    await waitForExpression(connection, 'document.querySelector(\'input[role="switch"]\') !== null', {
      label: '设置面板打开',
    })
    const dataDirTitleVisible = await evaluate(
      connection,
      `Array.from(document.querySelectorAll('[title]')).some((node) => node.getAttribute('title') === ${JSON.stringify(session.dataDir)})`,
    )
    expect(checks, '设置面板展示隔离数据目录', dataDirTitleVisible, session.dataDir)
    await evaluate(connection, 'document.querySelector(\'input[role="switch"]\').click()')
    rpc = await RpcClient.connect(endpoint.url, endpoint.token)
    await waitForRpcSetting(rpc, false)
    expect(checks, '设置开关写入 backend-rs', true)
    await clickSelector(connection, '[aria-label="设置"]')
    await waitForExpression(connection, 'document.querySelector(\'input[role="switch"]\') === null', {
      label: '设置面板关闭',
    })

    const initialSnapshot = await rpc.request('clipboardHistory.state.load')
    expect(checks, '后台快照包含收藏夹根节点', Boolean(initialSnapshot?.collections?.rootId), String(initialSnapshot?.collections?.rootId || ''))
    const folderSnapshot = await rpc.request('clipboardHistory.collections.createFolder', {
      parentId: initialSnapshot.collections.rootId,
      name: WS_FOLDER_NAME,
    })
    const wsFolder = Object.values(folderSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'folder' && node.name === WS_FOLDER_NAME,
    )
    expect(checks, 'WebSocket API 新建收藏夹', Boolean(wsFolder), WS_FOLDER_NAME)
    const itemSnapshot = await rpc.request('clipboardHistory.collections.createItem', {
      parentId: wsFolder.id,
      title: WS_ITEM_TITLE,
      content: { type: 'text', text: WS_ITEM_CONTENT },
    })
    const wsItem = Object.values(itemSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'item' && node.title === WS_ITEM_TITLE,
    )
    expect(checks, 'WebSocket API 新建条目', Boolean(wsItem), WS_ITEM_TITLE)
    const persistedSnapshot = await rpc.request('clipboardHistory.state.load')
    const persistedFolder = Object.values(persistedSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'folder' && node.name === WS_FOLDER_NAME,
    )
    const persistedItem = Object.values(persistedSnapshot?.collections?.nodes || {}).find(
      (node) => node?.type === 'item' && node.title === WS_ITEM_TITLE,
    )
    expect(checks, 'WebSocket 写入可重新读取', Boolean(persistedFolder && persistedItem))
    expect(checks, '界面设置已持久化到后台', persistedSnapshot?.settings?.autoMonitor === false)

    await clickSelector(connection, '[aria-label="剪贴板历史"]')
    await waitForExpression(connection, EMPTY_CLIPBOARD_EXPRESSION, { label: '切回剪贴板视图' })
    expect(checks, '视图切换回剪贴板', true)

    await delay(400)
    expect(checks, '0 console error', diagnostics.consoleErrors.length === 0, JSON.stringify(diagnostics.consoleErrors))
    expect(checks, '0 uncaught pageerror', diagnostics.pageErrors.length === 0, JSON.stringify(diagnostics.pageErrors))

    rpc.close()
    rpc = null
    diagnostics.dispose()
    diagnostics = null
    connection.close()
    connection = null
    await browser.close()
    browser = null

    await session.stopAll()
    await session.assertTrackedPortsClosed()
    session.assertSentinelClean('verify-ui-light')
    session.assertWorkspaceClean('verify-ui-light')

    checks.push({ name: '端口关闭', ok: true, detail: `web=${webPort}` })
    checks.push({ name: '哨兵用户主目录零越界', ok: true, detail: 'HOME/XDG/USERPROFILE/APPDATA/LOCALAPPDATA empty' })
    checks.push({ name: '源码仓零污染', ok: true, detail: 'git status 前后一致' })

    const report = buildReport({
      ok: true,
      error: null,
      checks,
      endpoint,
      webPort,
      sessionId: session.id,
      dataDir: session.dataDir,
      startedAt,
      diagnostics: { consoleErrors: [], pageErrors: [] },
    })
    writeReport(session.evidenceDir, 'ui-light-report.json', report)
    printChecks(checks)
    console.log(`[verify-ui-light] ALL PASS | session=${session.id}`)
  } catch (error) {
    keepOnFailure = true
    let pageSnapshot = null
    if (connection) {
      try {
        pageSnapshot = await evaluate(connection, `(() => ({
          text: document.body.innerText.slice(0, 4000),
          dialogs: document.querySelectorAll('[role="dialog"]').length,
        }))()`)
        console.error(`[verify-ui-light] 页面快照：${JSON.stringify(pageSnapshot)}`)
      } catch {
        // 页面可能已关闭。
      }
    }
    const report = buildReport({
      ok: false,
      error,
      checks,
      endpoint,
      webPort,
      sessionId: session.id,
      dataDir: session.dataDir,
      startedAt,
      diagnostics,
    })
    report.pageSnapshot = pageSnapshot
    try {
      const reportPath = writeReport(session.evidenceDir, 'ui-light-report.json', report)
      console.error(`[verify-ui-light] 留证报告：${reportPath}`)
    } catch (writeError) {
      console.error(`[verify-ui-light] 证据写入失败：${writeError.message}`)
    }
    printChecks(checks)
    throw error
  } finally {
    rpc?.close()
    diagnostics?.dispose()
    connection?.close()
    if (browser) await browser.close()
    await session.close({ keepDir: keepOnFailure, verifyPorts: false })
  }
}

async function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[verify-ui-light] 参数错误：${error.message}`)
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
    console.error(`[verify-ui-light] ${error instanceof Error ? error.message : String(error)}`)
    if (process.exitCode !== 1) process.exitCode = error instanceof VerificationError ? 1 : 2
  }
}

const invokedDirectly = process.argv[1] !== undefined
  && path.resolve(process.argv[1]) === SCRIPT_PATH
if (invokedDirectly) await main()

// 隔离实机核验：经 localinst 创建临时隔离会话，先灌入 showcase 数据，再拉起真实 backend-rs + Vite，
// 完成后停止进程树并硬核验端口关闭、哨兵主目录全空与源码工作区零污染。
// 纯 Node ESM，零第三方依赖。
import fs from 'node:fs'
import path from 'node:path'
import {
  createSession,
  reserveLoopbackPort,
  waitForCondition,
} from '../../../common/node-cdp/index.mjs'
import { digestTree } from '../../../eucli-testdata/lib/fs-utils.mjs'
import { VerificationError } from './errors.mjs'
import { verifyShowcaseInLease } from './showcase-verification.mjs'

function copyShowcaseIntoData(showcaseDir, dataDir) {
  const existing = fs.readdirSync(dataDir)
  if (existing.length > 0) {
    throw new VerificationError(`隔离 data 目录应为空，实际包含：${existing.join(', ')}`)
  }
  for (const entry of fs.readdirSync(showcaseDir, { withFileTypes: true })) {
    fs.cpSync(path.join(showcaseDir, entry.name), path.join(dataDir, entry.name), { recursive: true })
  }
  const sourceDigest = digestTree(showcaseDir).digest
  const targetDigest = digestTree(dataDir).digest
  if (sourceDigest !== targetDigest) {
    throw new VerificationError('showcase 数据灌入隔离 data 目录后摘要不一致')
  }
  return targetDigest
}

const DEV_ENDPOINT_PROBE_TIMEOUT_MS = 3_000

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
        const imageBaseUrl = String(payload?.imageBaseUrl || '')
        if (!/^ws:\/\/127\.0\.0\.1:\d+$/.test(url)) return null
        if (!/^http:\/\/127\.0\.0\.1:\d+\/images$/.test(imageBaseUrl)) return null
        return payload
      } catch {
        return null
      }
    },
    { timeoutMs: 60_000, intervalMs: 150 },
  )
}

/**
 * 完整隔离实机核验流程。无论成功失败，都会回收进程树、校验端口关闭与零污染。
 */
export async function runLeaseVerification({ repoRoot, backendBin, showcaseDir, log = () => {} }) {
  const harnessScript = path.join(repoRoot, 'scripts', 'dev-web-harness.mjs')
  const session = createSession('ch-verify-testdata', { repoRoot })
  const checks = []
  let webPort = null
  let verification = null
  let keepOnFailure = false

  try {
    log(`创建隔离会话：${session.id}`)
    checks.push({ name: '创建 localinst 隔离会话', ok: true, detail: session.id })

    log(`灌入 showcase 数据：${showcaseDir} -> ${session.dataDir}`)
    const digest = copyShowcaseIntoData(showcaseDir, session.dataDir)
    checks.push({ name: 'showcase 数据灌入隔离 data 目录', ok: true, detail: digest })

    webPort = session.trackPort(await reserveLoopbackPort())
    log(`拉起真实 backend-rs + Vite 进程树（web=${webPort}）`)
    const harnessProc = session.spawn(
      'dev-web-harness',
      process.execPath,
      [
        harnessScript,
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
        cwd: repoRoot,
        env: session.isolatedEnv({ CLIPBOARD_HISTORY_DISABLE_OS_MONITOR: '1' }),
      },
    )

    const endpoint = await waitForDevEndpoint(webPort, harnessProc)
    session.trackPort(Number(new URL(endpoint.url).port))
    session.trackPort(Number(new URL(endpoint.imageBaseUrl).port))
    checks.push({ name: '实例进程树就绪', ok: true, detail: `session=${session.id} web=${webPort}` })

    verification = await verifyShowcaseInLease({
      webPort,
      leaseDataDir: session.dataDir,
      tempDir: session.tempDir,
      showcaseDir,
      evidenceDir: session.evidenceDir,
      leaseInfo: { sessionId: session.id },
      log,
    })
    checks.push(...verification.checks)

    await session.stopAll()
    await session.assertTrackedPortsClosed()
    checks.push({ name: 'web 与侧车端口已关闭', ok: true, detail: `web=${webPort}` })
    session.assertSentinelClean('verify-testdata')
    checks.push({ name: '哨兵用户主目录零越界', ok: true, detail: 'clean' })
    session.assertWorkspaceClean('verify-testdata')
    checks.push({ name: '源码工作区零污染', ok: true, detail: 'clean' })

    return {
      sessionId: session.id,
      webPort,
      dataDir: session.dataDir,
      evidenceDir: session.evidenceDir,
      reportPath: verification?.reportPath || null,
      historyCount: verification?.historyCount ?? null,
      checks,
    }
  } catch (error) {
    keepOnFailure = true
    throw error
  } finally {
    await session.close({ keepDir: keepOnFailure, verifyPorts: false })
  }
}

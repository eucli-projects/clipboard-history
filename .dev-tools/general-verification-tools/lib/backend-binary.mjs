// backend-rs 可执行文件定位：优先复用显式路径或已装配/预编译的未陈旧 sidecar，缺少或陈旧时按需构建。
// 纯 Node ESM，零第三方依赖。
import fs from 'node:fs'
import path from 'node:path'
import { isFile, resolveHostTriple, runPnpm } from './runtime.mjs'

const BACKEND_EXE_BASE = 'clipboard-history-backend'
const BACKEND_MANIFEST = 'backend-rs/Cargo.toml'
const BACKEND_SOURCE_DIR = 'backend-rs/src'

export class BackendBinaryError extends Error {}

function executableSuffix() {
  return process.platform === 'win32' ? '.exe' : ''
}

function findPackagedCandidates(root) {
  const plainName = `${BACKEND_EXE_BASE}${executableSuffix()}`
  return [
    path.join(root, 'dist-app', 'v5-windows', 'package', plainName),
    path.join(root, 'dist-app', 'v5-windows-dev', 'package', plainName),
  ].filter(isFile)
}

function findBinariesDirCandidates(root) {
  const binariesDir = path.join(root, 'src-tauri', 'binaries')
  if (!fs.existsSync(binariesDir)) return []
  const suffix = executableSuffix()
  return fs
    .readdirSync(binariesDir)
    .filter((name) => name.startsWith(`${BACKEND_EXE_BASE}-`) && name.endsWith(suffix) && !name.startsWith(`${BACKEND_EXE_BASE}-.sea`))
    .map((name) => path.join(binariesDir, name))
    .filter(isFile)
}

/**
 * 源码侧最新修改时间：backend-rs/src 全量文件与 Cargo.toml。
 */
function latestSourceMtimeMs(root) {
  let latest = 0
  const stack = [path.join(root, BACKEND_MANIFEST), path.join(root, BACKEND_SOURCE_DIR)]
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

function fileMtimeMs(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs
  } catch {
    return 0
  }
}

function isBinaryStale(root, binaryPath) {
  const mtime = fileMtimeMs(binaryPath)
  if (!mtime) return true
  return latestSourceMtimeMs(root) > mtime
}

/**
 * 收集所有已有 backend-rs 候选（按修改时间从新到旧排序）。
 */
export function findExistingBackendCandidates(root) {
  const found = []
  for (const packaged of findPackagedCandidates(root)) {
    found.push(packaged)
  }
  const tuple = resolveHostTriple()
  if (tuple) {
    const candidate = path.join(root, 'src-tauri', 'binaries', `${BACKEND_EXE_BASE}-${tuple}${executableSuffix()}`)
    if (isFile(candidate)) found.push(candidate)
  } else {
    const candidates = findBinariesDirCandidates(root)
    if (candidates.length === 1) found.push(candidates[0])
    else if (candidates.length > 1) {
      throw new BackendBinaryError(`src-tauri/binaries 存在多个 backend 候选：${candidates.join(', ')}`)
    }
  }
  found.sort((left, right) => fileMtimeMs(right) - fileMtimeMs(left))
  return found
}

/**
 * 解析并确保 backend-rs 可执行文件可用。
 * 语义：显式环境变量优先；优先复用不陈旧于源码的最新已装配/已编译二进制（避免 CI 重复编译）；
 * 缺失或均已陈旧时，未指定 --skip-build 则自动执行 pnpm run build:backend。
 */
export async function ensureBackendBinary(root, { explicitBin = '', skipBuild = false, env = process.env, log = () => {} } = {}) {
  const explicit = String(explicitBin || env.CLIPBOARD_HISTORY_BACKEND_BIN || '').trim()
  if (explicit) {
    const resolved = path.resolve(explicit)
    if (!isFile(resolved)) throw new BackendBinaryError(`CLIPBOARD_HISTORY_BACKEND_BIN 指向的文件不存在：${resolved}`)
    return resolved
  }

  const candidates = findExistingBackendCandidates(root)
  if (candidates.length > 0 && skipBuild) return candidates[0]
  const fresh = candidates.find((candidate) => !isBinaryStale(root, candidate))
  if (fresh) return fresh
  if (candidates.length === 0 && skipBuild) {
    throw new BackendBinaryError('backend-rs 可执行文件缺失，且已指定 --skip-build')
  }

  log(candidates.length > 0 ? 'backend-rs 源码晚于二进制，开始重建：pnpm run build:backend' : 'backend-rs 可执行文件缺失，开始构建：pnpm run build:backend')
  const build = await runPnpm(root, ['run', 'build:backend'])
  if (build.code !== 0) throw new BackendBinaryError(`pnpm run build:backend 失败（exit=${build.code}）`)
  const built = findExistingBackendCandidates(root)[0]
  if (!built) throw new BackendBinaryError('构建完成但仍未找到 backend-rs 可执行文件')
  return built
}

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  extractUserDataDir,
  isAppPageUrl,
  normalizeAppDir,
  parseArgs,
} from './run.mjs'

test('verify-desktop-silent: parseArgs handles defaults, flags, and rejects malformed arguments', () => {
  assert.deepEqual(parseArgs([]), { appDir: '', buildIfMissing: false, help: false })
  assert.deepEqual(parseArgs(['--app-dir', 'pkg', '--build-if-missing']), {
    appDir: 'pkg',
    buildIfMissing: true,
    help: false,
  })
  assert.equal(parseArgs(['--help']).help, true)
  assert.throws(() => parseArgs(['--app-dir']), /缺少取值/)
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('verify-desktop-silent: isAppPageUrl and extractUserDataDir parse WebView2 targets accurately', () => {
  assert.equal(isAppPageUrl('http://tauri.localhost/'), true)
  assert.equal(isAppPageUrl('http://127.0.0.1:1433/'), true)
  assert.equal(isAppPageUrl('about:blank'), false)

  assert.equal(
    extractUserDataDir('msedgewebview2.exe "--user-data-dir=C:\\tmp\\wv2" --type=renderer'),
    'C:\\tmp\\wv2',
  )
  assert.equal(
    extractUserDataDir('msedgewebview2.exe --user-data-dir="\\\\?\\C:\\tmp\\wv2"'),
    'C:\\tmp\\wv2',
  )
  assert.equal(extractUserDataDir('msedgewebview2.exe --type=gpu'), '')
})

test('verify-desktop-silent: normalizeAppDir resolves direct package dir and parent stage dir', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-verify-desktop-silent-'))
  try {
    const stageDir = path.join(tempRoot, 'stage')
    const pkgDir = path.join(stageDir, 'package')
    fs.mkdirSync(pkgDir, { recursive: true })
    fs.writeFileSync(path.join(pkgDir, 'clipboard-history-app.exe'), '')

    assert.equal(normalizeAppDir(tempRoot, 'stage'), pkgDir)
    assert.equal(normalizeAppDir(tempRoot, path.join('stage', 'package')), pkgDir)
    assert.equal(normalizeAppDir(tempRoot, 'missing'), null)
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  parseArgs,
  resolveRustEnv,
  restoreSchemas,
  snapshotSchemas,
} from './run.mjs'

test('verify-app-lint: parseArgs handles defaults, flags, and rejects unknown flags', () => {
  assert.deepEqual(parseArgs([]), { rustTest: false, help: false })
  assert.deepEqual(parseArgs(['--rust-test']), { rustTest: true, help: false })
  assert.deepEqual(parseArgs(['-h']), { rustTest: false, help: true })
  assert.deepEqual(parseArgs(['--help']), { rustTest: false, help: true })
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('verify-app-lint: resolveRustEnv preserves explicit CARGO_TARGET_DIR and redirects overly long target paths', () => {
  const shortRoot = path.join('C:', 'repo')
  const explicit = resolveRustEnv(shortRoot, 'src-tauri', { CARGO_TARGET_DIR: 'D:\\custom-target' })
  assert.equal(explicit.CARGO_TARGET_DIR, 'D:\\custom-target')

  const longRoot = path.join('C:', 'a'.repeat(120))
  const redirected = resolveRustEnv(longRoot, 'backend-rs', {})
  assert.ok(redirected.CARGO_TARGET_DIR?.includes('clipboard-history-cargo-target-backend-rs'))
})

test('verify-app-lint: snapshotSchemas and restoreSchemas restore mutated/deleted files and remove extra json files', () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-verify-app-lint-'))
  try {
    const schemaDir = path.join(tempRoot, 'src-tauri', 'gen', 'schemas')
    fs.mkdirSync(schemaDir, { recursive: true })
    const kept = path.join(schemaDir, 'desktop-schema.json')
    const removed = path.join(schemaDir, 'acl-manifests.json')
    const added = path.join(schemaDir, 'extra.json')
    fs.writeFileSync(kept, '{"v":1}\n', 'utf8')
    fs.writeFileSync(removed, '{"acl":1}\n', 'utf8')

    const snapshot = snapshotSchemas(tempRoot)
    fs.writeFileSync(kept, '{"v":999}\n', 'utf8')
    fs.rmSync(removed)
    fs.writeFileSync(added, '{"extra":true}\n', 'utf8')

    restoreSchemas(snapshot)
    assert.equal(fs.readFileSync(kept, 'utf8'), '{"v":1}\n')
    assert.equal(fs.readFileSync(removed, 'utf8'), '{"acl":1}\n')
    assert.equal(fs.existsSync(added), false)
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
})

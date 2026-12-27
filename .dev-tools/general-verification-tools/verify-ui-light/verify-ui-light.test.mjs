import assert from 'node:assert/strict'
import test from 'node:test'
import { parseArgs } from './run.mjs'

test('verify-ui-light: parseArgs handles defaults, --skip-build, --help, and rejects unknown flags', () => {
  assert.deepEqual(parseArgs([]), { skipBuild: false, help: false })
  assert.deepEqual(parseArgs(['--skip-build']), { skipBuild: true, help: false })
  assert.deepEqual(parseArgs(['-h']), { skipBuild: false, help: true })
  assert.deepEqual(parseArgs(['--help']), { skipBuild: false, help: true })
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { createRandom, parseArgs } from './run.mjs'

test('verify-ui-property: parseArgs parses seed, steps, skip-build and rejects invalid ranges', () => {
  const parsed = parseArgs(['--seed', '42', '--steps', '16', '--skip-build'])
  assert.deepEqual(parsed, {
    seed: 42,
    steps: 16,
    skipBuild: true,
    help: false,
  })
  assert.equal(parseArgs(['--help']).help, true)
  assert.throws(() => parseArgs(['--steps', '0']), /必须是/)
  assert.throws(() => parseArgs(['--steps', '401']), /必须是/)
  assert.throws(() => parseArgs(['--seed', 'abc']), /必须是/)
  assert.throws(() => parseArgs(['--seed']), /缺少取值/)
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('verify-ui-property: createRandom generates identical deterministic sequences for the same seed', () => {
  const rngA = createRandom(20261211)
  const rngB = createRandom(20261211)
  const seqA = Array.from({ length: 12 }, () => rngA.next())
  const seqB = Array.from({ length: 12 }, () => rngB.next())
  assert.deepEqual(seqA, seqB)
})

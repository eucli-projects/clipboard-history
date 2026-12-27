import assert from 'node:assert/strict'
import test from 'node:test'
import { parseArgs, parseReadyFrame } from '../run.mjs'

test('verify-isolation: parseArgs parses known flags and rejects unknown args', () => {
  const parsed = parseArgs(['--backend-exe', 'a.exe', '--app-dir', 'pkg', '--sidecar-only'])
  assert.equal(parsed.backendExe, 'a.exe')
  assert.equal(parsed.appDir, 'pkg')
  assert.equal(parsed.sidecarOnly, true)
  assert.equal(parsed.help, false)

  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
  assert.throws(() => parseArgs(['--backend-exe']), /缺少取值/)
})

test('verify-isolation: parseReadyFrame extracts websocket url, imageBaseUrl, ports and dataDir', () => {
  const stdout = [
    'some log line',
    JSON.stringify({
      type: 'ready',
      dataDir: 'C:\\temp\\iso-a',
      ipc: {
        url: 'ws://127.0.0.1:41234',
        imageBaseUrl: 'http://127.0.0.1:41235/images',
        mode: 'direct',
      },
    }),
  ].join('\n')
  assert.deepEqual(parseReadyFrame(stdout), {
    url: 'ws://127.0.0.1:41234',
    port: 41234,
    imageBaseUrl: 'http://127.0.0.1:41235/images',
    imagePort: 41235,
    dataDir: 'C:\\temp\\iso-a',
  })
  assert.equal(parseReadyFrame('no ready here'), null)
})

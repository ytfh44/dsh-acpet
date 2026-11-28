import { test } from 'node:test'
import assert from 'node:assert/strict'
import { probeHint, markHinted, PROBE_HINT_CODES } from '../../host/hints.js'

/** Minimal error carrying the client's stable code. */
function errorOf(code, details) {
  const error = new Error('boom')
  error.code = code
  if (details) error.details = details
  return error
}

test('capability errors end with a concrete refresh instruction', () => {
  for (const code of Object.keys(PROBE_HINT_CODES)) {
    const hint = probeHint(errorOf(code), { target: 'omp' })
    assert.equal(typeof hint, 'string', code)
    assert.equal(hint.startsWith('\n\n'), true, code)
    assert.equal(hint.trimEnd().endsWith('until that refresh completes.'), true, code)
    assert.match(hint, /Strong recommendation/)
    assert.match(hint, /acp_probe/)
    assert.match(hint, /"target":"omp"/)
    assert.match(hint, /"refresh":true/)
  }
})

test('the hint stays at the very end of the message', () => {
  const error = errorOf('ACP_METHOD_UNSUPPORTED')
  error.message = 'session/delete is not supported'
  const hint = probeHint(error, { target: 'omp' })
  assert.equal(('session/delete is not supported' + hint).endsWith(hint), true)
})

test('non-capability errors never get the hint', () => {
  for (const code of ['ACP_RUN_CONFLICT', 'ACP_RUN_TIMEOUT', 'ACP_SESSION_UNKNOWN', 'ACP_AUTH_REQUIRED', 'ACP_PROBE_FAILED', 'ACP_INVALID_REQUEST', 'ACP_DISCONNECTED']) {
    assert.equal(probeHint(errorOf(code), { target: 'omp' }), null, code)
  }
  assert.equal(probeHint(new Error('plain'), {}), null)
  assert.equal(probeHint('not an error', {}), null)
  assert.equal(probeHint(null, {}), null)
})

test('the policy switch and the duplicate marker are honoured', () => {
  assert.equal(probeHint(errorOf('ACP_SPAWN_FAILED'), { target: 'omp', enabled: false }), null)
  const error = markHinted(errorOf('ACP_UNAVAILABLE'))
  assert.equal(probeHint(error, { target: 'omp' }), null)
})

test('an unknown target still yields a copyable call', () => {
  const hint = probeHint(errorOf('ACP_PROTOCOL_MISMATCH'), {})
  assert.match(hint, /with \{"depth":"shallow","refresh":true\}/)
})

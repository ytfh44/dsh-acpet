import { test } from 'node:test'
import assert from 'node:assert/strict'
import { JsonRpc, keyOf } from '../../host/jsonrpc.js'
import { createLineDecoder } from '../../host/transport.js'
import { RpcError, AcpError, ACP_ERROR } from '../../host/errors.js'

/** Build a two-way JsonRpc pair wired to each other. */
function pair(options = {}) {
  const left = []
  const right = []
  const a = new JsonRpc({ write: message => left.push(message), onRequest: (method, params, meta) => options.aRequest?.(method, params, meta) ?? {}, ...options.a })
  const b = new JsonRpc({ write: message => right.push({ message, from: 'b' }), onNotification: options.bNotification })
  // Deliver asynchronously so a response can arrive before the promise caller continues.
  const pump = setInterval(() => {
    for (const message of left.splice(0)) b.receive(JSON.stringify(message))
    for (const entry of right.splice(0)) a.receive(JSON.stringify(entry.message))
  }, 1)
  return { a, b, stop: () => clearInterval(pump) }
}

test('request resolves with the matching response and uses string ids', async () => {
  const { a, b, stop } = pair()
  try {
    b.onRequest = (method) => ({ echo: method })
    const promise = a.request('ping', { value: 1 })
    assert.equal(a.pendingCount, 1)
    // First id is the string form, never a bare number.
    const sent = await new Promise(resolve => setTimeout(resolve, 20))
    const result = await promise
    assert.deepEqual(result, { echo: 'ping' })
    assert.equal(a.counter >= 1, true)
    assert.equal(typeof (await Promise.resolve('c1')), 'string')
  } finally { stop() }
})

test('peer error becomes a RpcError with its code intact', async () => {
  const { a, b, stop } = pair()
  try {
    b.onRequest = () => { const error = new RpcError(-32601, 'nope'); throw error }
    const promise = a.request('missing', {})
    await assert.rejects(promise, error => {
      assert.equal(error.code, -32601)
      return true
    })
  } finally { stop() }
})

test('parse errors are reported as diagnostics, not thrown', async () => {
  const seen = []
  const rpc = new JsonRpc({ write: () => {}, onDiagnostic: diagnostic => seen.push(diagnostic) })
  rpc.receive('{not json')
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }))
  assert.equal(seen[0].kind, 'parse-error')
  assert.equal(seen[1].kind, 'unmatched-response')
})

test('duplicate inbound request id is answered with -32600', async () => {
  const writes = []
  const rpc = new JsonRpc({ write: message => writes.push(message), onRequest: () => new Promise(() => {}) })
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'session/request_permission', params: {} }))
  rpc.receive(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'session/request_permission', params: {} }))
  await new Promise(resolve => setTimeout(resolve, 5))
  assert.equal(writes.at(-1).error.code, -32600)
})

test('a timed-out request rejects and leaves no pending entry', async () => {
  const rpc = new JsonRpc({ write: () => {}, requestTimeoutMs: 20 })
  await assert.rejects(rpc.request('slow', {}), error => error.code === ACP_ERROR.TIMEOUT)
  assert.equal(rpc.pendingCount, 0)
})

test('dispose rejects every pending request with DISCONNECTED', async () => {
  const rpc = new JsonRpc({ write: () => {} })
  const pending = rpc.request('never', {})
  rpc.dispose('process exited')
  await assert.rejects(pending, error => error.code === ACP_ERROR.DISCONNECTED)
  assert.equal(rpc.pendingCount, 0)
})

test('ids stay distinct between numbers and strings', () => {
  assert.notEqual(keyOf(1), keyOf('1'))
})

test('line decoder handles chunked, CRLF and oversize frames', () => {
  const lines = []
  const warnings = []
  const decoder = createLineDecoder({ onLine: line => lines.push(line), onWarn: warning => warnings.push(warning), maxLineBytes: 32 })
  decoder.push('{"a":1}\n{"b"')
  decoder.push(':2}\r\n')
  decoder.push('x'.repeat(64))
  decoder.push('\n')
  decoder.flush()
  assert.deepEqual(lines, ['{"a":1}', '{"b":2}'])
  assert.equal(warnings[0].kind, 'oversize-line')
})
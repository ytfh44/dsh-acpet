import { test } from 'node:test'
import assert from 'node:assert/strict'
import { classifyOutcome, createCapabilityState, declaredState, fingerprintOf, mismatchesOf, noteCall, noteProbe, summarize, verdictFor, VERDICT } from '../../host/capability.js'
import { RpcError } from '../../host/errors.js'

const fullInit = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, audio: false, embeddedContext: true },
    sessionCapabilities: { list: {}, delete: {}, resume: {}, close: {} },
    auth: { logout: {} },
  },
  agentInfo: { name: 'mock', version: '1.0.0' },
  authMethods: [],
}

const minimalInit = { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {}, sessionCapabilities: {} }, agentInfo: { name: 'mock', version: '1.0.0' }, authMethods: [] }

test('declared state maps each optional capability onto its method', () => {
  const declared = declaredState(fullInit)
  assert.equal(declared.declared['session/delete'].verdict, VERDICT.SUPPORTED)
  assert.equal(declared.declared['session/load'].verdict, VERDICT.SUPPORTED)
  assert.equal(declared.declared['session/prompt'].verdict, VERDICT.SUPPORTED)
  assert.equal(declared.declared['session/set_mode'].verdict, VERDICT.UNKNOWN)
  const minimal = declaredState(minimalInit)
  assert.equal(minimal.declared['session/list'].verdict, VERDICT.UNSUPPORTED)
  assert.equal(minimal.declared['session/delete'].verdict, VERDICT.UNSUPPORTED)
})

test('runtime evidence outranks probe evidence outranks declaration', () => {
  const state = createCapabilityState(fullInit, { command: 'mock', args: [] })
  state.declared['session/list'] = { verdict: VERDICT.SUPPORTED, source: 'declared', at: 1 }
  noteProbe(state, 'session/list', { ok: false, error: new RpcError(-32601, 'no') }, 2)
  assert.equal(verdictFor(state, 'session/list').verdict, VERDICT.UNSUPPORTED)
  assert.equal(verdictFor(state, 'session/list').source, 'probe')
  noteCall(state, 'session/list', { ok: true }, 3)
  assert.equal(verdictFor(state, 'session/list').verdict, VERDICT.SUPPORTED)
  assert.equal(verdictFor(state, 'session/list').source, 'runtime')
  assert.equal(verdictFor(state, 'session/unknown_method').verdict, VERDICT.UNKNOWN)
})

test('a declared claim that probing refutes is a mismatch, not a silent correction', () => {
  const state = createCapabilityState(fullInit, { command: 'mock', args: [] })
  noteProbe(state, 'session/delete', { ok: false, error: new RpcError(-32601, 'missing') })
  const mismatches = mismatchesOf(state)
  assert.equal(mismatches.length, 1)
  assert.equal(mismatches[0].method, 'session/delete')
  assert.equal(mismatches[0].kind, 'declared-observed-conflict')
  assert.equal(mismatches[0].declared, VERDICT.SUPPORTED)
  assert.equal(mismatches[0].observed, VERDICT.UNSUPPORTED)
})

test('an implementation the server never advertised is reported as a conflict', () => {
  const state = createCapabilityState(minimalInit, { command: 'mock', args: [] })
  noteProbe(state, 'session/delete', { ok: true })
  const mismatch = mismatchesOf(state)[0]
  assert.equal(mismatch.kind, 'declared-observed-conflict')
  assert.equal(mismatch.declared, VERDICT.UNSUPPORTED)
  assert.equal(mismatch.observed, VERDICT.SUPPORTED)
})

test('error classification covers the ACP/Vocabulary codes', () => {
  assert.equal(classifyOutcome({ ok: false, error: new RpcError(-32601, 'x') }).verdict, VERDICT.UNSUPPORTED)
  assert.equal(classifyOutcome({ ok: false, error: new RpcError(-32602, 'x') }).verdict, VERDICT.SUPPORTED)
  assert.equal(classifyOutcome({ ok: false, error: new RpcError(-32000, 'x') }).verdict, VERDICT.AUTH_REQUIRED)
  assert.equal(classifyOutcome({ ok: false, timedOut: true }).verdict, VERDICT.TIMEOUT)
  assert.equal(classifyOutcome({ ok: true }).verdict, VERDICT.SUPPORTED)
})

test('fingerprints depend on build identity, not on agent version strings', () => {
  const a = fingerprintOf({ command: '/bin/agent', args: ['acp'], mtimeMs: 10, size: 100 })
  const b = fingerprintOf({ command: '/bin/agent', args: ['acp'], mtimeMs: 10, size: 100 })
  const c = fingerprintOf({ command: '/bin/agent', args: ['acp'], mtimeMs: 11, size: 100 })
  assert.equal(a, b)
  assert.notEqual(a, c)
})

test('summary exposes verdicts, sources and mismatches', () => {
  const state = createCapabilityState(fullInit, { command: 'mock', args: [] })
  noteProbe(state, 'session/list', { ok: true })
  const summary = summarize(state)
  assert.equal(summary.protocolVersion, 1)
  assert.equal(summary.agentInfo.version, '1.0.0')
  assert.equal(summary.verdicts.some(item => item.method === 'session/list' && item.verdict === VERDICT.SUPPORTED), true)
})
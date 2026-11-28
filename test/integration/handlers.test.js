import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createClientHandlers } from '../../host/client-handlers.js'
import { createNodeSpawnAdapter } from '../../host/transport.js'
import { RpcError } from '../../host/errors.js'

async function setup({ policy = { permissions: 'allow_once', fs: { read: true, write: true, strictRoots: true, maxBytes: 4096 }, terminal: { enabled: true, maxSessions: 2, maxBytes: 4096 }, elicit: 'cancel' }, ask, workspace } = {}) {
  const cwd = workspace ?? await mkdtemp(join(tmpdir(), 'acpet-handler-'))
  const handlers = createClientHandlers({
    policy,
    spawn: createNodeSpawnAdapter(),
    rootsFor: sessionId => (sessionId === 's1' ? { cwd, roots: [cwd] } : null),
    ask: ask ?? (async () => null),
    limits: { maxBytes: policy.fs.maxBytes },
  })
  return { handlers, cwd, cleanup: async () => { handlers.dispose(); await rm(cwd, { recursive: true, force: true }).catch(() => {}) } }
}

test('fs read and write stay inside the session root set', async () => {
  const s = await setup()
  try {
    await writeFile(join(s.cwd, 'file.txt'), 'line one\nline two\nline three', 'utf8')
    const read = await s.handlers.handle('fs/read_text_file', { sessionId: 's1', path: join(s.cwd, 'file.txt'), line: 2, limit: 1 }, { id: 1 })
    assert.equal(read.content, 'line two')
    await s.handlers.handle('fs/write_text_file', { sessionId: 's1', path: join(s.cwd, 'written.txt'), content: 'hello' }, { id: 2 })
    assert.equal(await readFile(join(s.cwd, 'written.txt'), 'utf8'), 'hello')
    await assert.rejects(s.handlers.handle('fs/read_text_file', { sessionId: 's1', path: join(s.cwd, '..', 'outside.txt') }, { id: 3 }), error => {
      assert.equal(error.code, -32602)
      return true
    })
  } finally { await s.cleanup() }
})

test('a disabled write capability is refused with METHOD_NOT_FOUND', async () => {
  const s = await setup({ policy: { permissions: 'allow_once', fs: { read: true, write: false, strictRoots: true, maxBytes: 4096 }, terminal: { enabled: true }, elicit: 'cancel' } })
  try {
    await assert.rejects(s.handlers.handle('fs/write_text_file', { sessionId: 's1', path: join(s.cwd, 'x.txt'), content: 'x' }, { id: 1 }), error => error.code === -32601)
  } finally { await s.cleanup() }
})

test('an unknown session cannot touch the filesystem', async () => {
  const s = await setup()
  try {
    await assert.rejects(s.handlers.handle('fs/read_text_file', { sessionId: 'other', path: join(s.cwd, 'x.txt') }, { id: 1 }), error => error.code === -32602)
  } finally { await s.cleanup() }
})

test('terminal lifecycle runs, reports output and releases', async () => {
  const s = await setup()
  try {
    const created = await s.handlers.handle('terminal/create', { sessionId: 's1', command: process.execPath, args: ['-e', 'console.log("terminal-ok")'], cwd: s.cwd }, { id: 1 })
    assert.match(created.terminalId, /^term-/)
    const waited = await s.handlers.handle('terminal/wait_for_exit', { sessionId: 's1', terminalId: created.terminalId }, { id: 2 })
    assert.equal(waited.exitCode, 0)
    const output = await s.handlers.handle('terminal/output', { sessionId: 's1', terminalId: created.terminalId }, { id: 3 })
    assert.equal(output.output.includes('terminal-ok'), true)
    assert.equal(output.truncated, false)
    await s.handlers.handle('terminal/release', { sessionId: 's1', terminalId: created.terminalId }, { id: 4 })
    await assert.rejects(s.handlers.handle('terminal/output', { sessionId: 's1', terminalId: created.terminalId }, { id: 5 }), error => error.code === -32002)
  } finally { await s.cleanup() }
})

test('a terminal outside the root set is refused', async () => {
  const s = await setup()
  try {
    await assert.rejects(s.handlers.handle('terminal/create', { sessionId: 's1', command: process.execPath, args: ['-v'], cwd: join(s.cwd, '..') }, { id: 1 }), error => error.code === -32602)
  } finally { await s.cleanup() }
})

test('permission requests follow the policy and can be suspended for a decision', async () => {
  const options = [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }]
  const allowed = await setup()
  try {
    const result = await allowed.handlers.handle('session/request_permission', { sessionId: 's1', toolCall: { toolCallId: 'c' }, options }, { id: 1 })
    assert.deepEqual(result, { outcome: { outcome: 'selected', optionId: 'allow' } })
  } finally { await allowed.cleanup() }
  const asked = await setup({ policy: { permissions: 'ask', fs: { read: true, write: true, strictRoots: true, maxBytes: 4096 }, terminal: { enabled: true }, elicit: 'cancel' }, ask: async () => 'reject' })
  try {
    const result = await asked.handlers.handle('session/request_permission', { sessionId: 's1', toolCall: { toolCallId: 'c' }, options }, { id: 2 })
    assert.deepEqual(result, { outcome: { outcome: 'selected', optionId: 'reject' } })
  } finally { await asked.cleanup() }
})

test('elicitation is cancelled by default and unknown methods are refused', async () => {
  const s = await setup()
  try {
    const result = await s.handlers.handle('elicitation/create', { sessionId: 's1', message: 'pick' }, { id: 1 })
    assert.deepEqual(result, { action: 'cancel' })
    await assert.rejects(s.handlers.handle('session/unknown', {}, { id: 2 }), error => error.code === -32601)
  } finally { await s.cleanup() }
})

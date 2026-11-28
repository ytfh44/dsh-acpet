import { test } from 'node:test'
import assert from 'node:assert/strict'
import { startMock, until } from '../helpers/mock-connection.mjs'

test('subagent sessions are announced, patched and inspectable', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'subagent' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    await mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'delegate' }], timeoutMs: 5000 })
    const children = mock.transcript.children(created.sessionId)
    assert.equal(children.length, 1)
    const child = children[0]
    assert.equal(child.sessionId, 'child-1')
    assert.equal(child.title, 'Test investigator')
    assert.equal(child.cwd, mock.cwd)
    assert.equal(child.state.state, 'idle')
    assert.equal(child.state.stopReason, 'end_turn')
    assert.deepEqual(child.capabilities, { cancel: {} })
    assert.equal(child.messages.some(message => message.text.includes('Looking into it')), true)
    assert.equal(child.toolCalls.length, 1)
    assert.equal(child.sessionMessages[0].senderSessionId, created.sessionId)
    assert.equal(child.sessionMessages[0].text, 'Investigate the failing test.')
  } finally { await mock.stop() }
})

test('a child update arriving before its announcement is a recorded diagnostic', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'no-announce' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    await mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'orphan' }], timeoutMs: 5000 })
    const diagnostics = mock.transcript.diagnostics()
    assert.equal(diagnostics.some(item => item.kind === 'unannounced-child'), true)
    assert.equal(mock.transcript.children(created.sessionId).length, 0)
  } finally { await mock.stop() }
})

test('child work state follows the announced patch semantics', async () => {
  const mock = await startMock({ profile: 'full', scenario: 'subagent' })
  try {
    const created = await mock.connection.newSession({ cwd: mock.cwd, mcpServers: [] })
    await mock.connection.prompt({ sessionId: created.sessionId, prompt: [{ type: 'text', text: 'delegate' }], timeoutMs: 5000 })
    const child = mock.transcript.session('child-1')
    assert.equal(child.parentId, created.sessionId)
    assert.equal(child.seq > 0, true)
  } finally { await mock.stop() }
})

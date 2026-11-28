import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createTranscriptStore } from '../../host/transcript.js'
import { trimJson } from '../../host/transcript.js'

const limits = { maxEvents: 4, maxEventBytes: 4096, maxTranscriptBytes: 4096, maxItems: 10, maxStringLength: 100 }

test('message chunks coalesce by messageId and by role when absent', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('s1', { cwd: '/tmp', additionalDirectories: [] })
  store.append('s1', { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'a' } })
  store.append('s1', { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'b' } })
  store.append('s1', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think1' } })
  store.append('s1', { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'think2' } })
  const view = store.session('s1')
  assert.equal(view.messages.length, 2)
  assert.equal(view.messages[0].text, 'ab')
  assert.equal(view.messages[1].role, 'thought')
  assert.equal(view.messages[1].text, 'think1think2')
})

test('tool calls patch by id and keep one entry', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('s1', {})
  store.append('s1', { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'read', kind: 'read', status: 'pending' })
  store.append('s1', { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'ok' } }] })
  const view = store.session('s1')
  assert.equal(view.toolCalls.length, 1)
  assert.equal(view.toolCalls[0].status, 'completed')
  assert.equal(view.toolCalls[0].title, 'read')
})

test('subagent announcements patch with null-clearing semantics', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('parent', { cwd: '/tmp' })
  store.append('parent', { sessionUpdate: 'subagent_update', sessionId: 'child', title: 'Investigator', description: 'looks around', capabilities: { cancel: {} }, state: { state: 'running' }, cwd: '/tmp/sub' })
  store.append('child', { sessionUpdate: 'agent_message_chunk', messageId: 'cm', content: { type: 'text', text: 'child output' } })
  store.append('parent', { sessionUpdate: 'subagent_update', sessionId: 'child', title: null, state: { state: 'idle', stopReason: 'end_turn' } })
  const children = store.children('parent')
  assert.equal(children.length, 1)
  assert.equal(children[0].title, null)
  assert.equal(children[0].cwd, '/tmp/sub')
  assert.equal(children[0].state.state, 'idle')
  assert.equal(children[0].messages.length, 1)
})

test('capabilities are replaced as a whole, not merged', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('parent', {})
  store.append('parent', { sessionUpdate: 'subagent_update', sessionId: 'child', capabilities: { cancel: {} } })
  store.append('parent', { sessionUpdate: 'subagent_update', sessionId: 'child', capabilities: {} })
  assert.equal(store.session('child').parentId, 'parent')
  const children = store.children('parent')
  assert.deepEqual(children[0].capabilities, {})
})

test('a child update before its announcement is recorded as a diagnostic', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('parent', {})
  store.append('ghost', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'orphan' } })
  const diagnostics = store.diagnostics()
  assert.equal(diagnostics[0].kind, 'unannounced-child')
  assert.equal(diagnostics[0].sessionId, 'ghost')
})

test('session-directed messages keep their participants and streamed content', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('child', {})
  store.append('child', { sessionUpdate: 'session_message', messageId: 'm1', senderSessionId: 'parent', recipientSessionId: 'child', content: [{ type: 'text', text: 'do it' }] })
  store.append('child', { sessionUpdate: 'session_message_chunk', messageId: 'm1', content: { type: 'text', text: ' now' } })
  const view = store.session('child')
  assert.equal(view.sessionMessages[0].text, 'do it now')
  assert.equal(view.sessionMessages[0].senderSessionId, 'parent')
})

test('unknown update variants are preserved verbatim', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('s1', {})
  store.append('s1', { sessionUpdate: '_vendor_thing', payload: 42 })
  const view = store.session('s1')
  assert.equal(view.unknown[0].kind, '_vendor_thing')
  assert.equal(view.unknown[0].payload.payload, 42)
})

test('event pages honour the cursor, type filter and bound', () => {
  const store = createTranscriptStore(limits)
  store.registerRoot('s1', {})
  for (let index = 0; index < 6; index += 1) store.append('s1', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: String(index) } })
  const page = store.events('s1', { since: 2, limit: 2 })
  assert.equal(page.events.length, 2)
  assert.equal(page.nextSeq, 4)
  assert.equal(page.truncated, true)
  assert.equal(store.session('s1').droppedEvents >= 2, true)
})

test('trimJson bounds strings, arrays and depth', () => {
  const value = { text: 'x'.repeat(150), items: Array.from({ length: 15 }, (_, index) => index) }
  const trimmed = trimJson(value, limits)
  assert.equal(trimmed.text.length < 160, true)
  assert.equal(trimmed.items.length, 11)
})
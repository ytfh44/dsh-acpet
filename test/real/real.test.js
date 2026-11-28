import { test } from 'node:test'
import assert from 'node:assert/strict'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { createTranscriptStore } from '../../host/transcript.js'
import { createRegistry } from '../../host/registry.js'
import { createProber } from '../../host/prober.js'
import { createService } from '../../host/service.js'
import { createNodeSpawnAdapter } from '../../host/transport.js'
import { resolveExecutable, verifyExecutable } from '../../scripts/resolve-executable.mjs'

const REAL = process.env.ACPET_REAL === '1'
const TARGET = process.env.ACPET_TARGET ?? 'omp'
const PROMPT = process.env.ACPET_PROMPT ?? 'Reply with exactly: OK'

const CANDIDATES = {
  omp: [join(homedir(), '.bun', 'bin', 'omp.exe'), 'omp'],
  opencode: [
    join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
    join(homedir(), '.bun', 'bin', 'opencode.exe'),
    'opencode',
  ],
}

async function harness() {
  const workspace = await mkdtemp(join(tmpdir(), 'acpet-real-'))
  const transcript = createTranscriptStore({ maxEvents: 4000, maxEventBytes: 262144 })
  const spawn = createNodeSpawnAdapter()
  const ctx = { workingDirectory: { defaultDirectory: workspace, get: () => workspace }, get: () => undefined }
  let resolved = null
  for (const candidate of CANDIDATES[TARGET] ?? []) {
    try {
      const path = candidate.includes('/') || candidate.includes('\\') ? candidate : await resolveExecutable(candidate)
      const verdict = await verifyExecutable(path)
      if (verdict.ok) { resolved = path; break }
    } catch { /* next candidate */ }
  }
  if (!resolved) throw new Error('no working ' + TARGET + ' executable')
  const config = {
    targets: [{ id: TARGET, command: resolved, args: ['acp'], title: TARGET, env: {} }],
    defaultTarget: TARGET,
    connectTimeoutMs: 30000,
    requestTimeoutMs: 60000,
    promptWaitMs: 180000,
    maxPromptWaitMs: 300000,
    dataDir: join(workspace, 'dsh-acpet-data'),
    probe: { defaultDepth: 'shallow', staleAfterMs: 3600000, deepTimeoutMs: 180000 },
    policy: { permissions: 'allow_once', fs: { read: true, write: true, strictRoots: true, maxBytes: 1048576 }, terminal: { enabled: true, maxSessions: 2, maxBytes: 262144 }, elicit: 'cancel' },
    limits: { maxSessionsPerConnection: 8, maxEventsPerSession: 4000, maxEventBytes: 262144, maxTranscriptBytes: 2097152 },
  }
  const registry = createRegistry({ ctx, config, transcript, spawn })
  const prober = createProber({ registry, transcript, config })
  const service = createService({ ctx, config, transcript, registry, prober })
  const exec = { agent: { session: { id: 'real-test', header: { cwd: workspace } } }, signal: undefined }
  return {
    service, registry, transcript, workspace, exec, resolved,
    cleanup: async () => {
      await registry.disposeAll().catch(() => {})
      await new Promise(resolve => setTimeout(resolve, 100))
      await rm(workspace, { recursive: true, force: true }).catch(() => {})
    },
  }
}

test('real ACP agent: initialize, session, prompt, inspection', { skip: REAL ? false : 'set ACPET_REAL=1 to run against a real agent', timeout: 300000 }, async t => {
  const h = await harness()
  try {
    const connected = await h.service.connect(h.exec.agent, { session: true })
    assert.equal(connected.protocolVersion, 1)
    assert.equal(connected.reused, false)
    assert.equal(typeof connected.session.sessionId, 'string')

    let result
    try {
      result = await h.service.prompt(h.exec.agent, h.exec, { prompt: PROMPT, waitMs: 180000, model: process.env.ACPET_MODEL })
    } catch (error) {
      const message = String(error?.message ?? error)
      // A model-side refusal is an account/provider state, not a protocol defect:
      // the client must report it faithfully, then the turn-dependent checks skip.
      if (/usage limit|quota|rate limit|provider authentication|authentication required|connect a provider|login/i.test(message)) {
        assert.equal(error.code === 'ACP_FAILED' || error.code === 'ACP_AUTH_REQUIRED', true, message)
        t.skip('agent reached its model but refused the turn: ' + message.slice(0, 160))
        return
      }
      throw error
    }
    // A real coding agent may take longer than any fixed wait window; if the
    // turn is still running, prove the client can cancel it cleanly instead of
    // pretending the turn finished.
    if (result.state === 'running') {
      const cancelled = await h.service.cancel(h.exec.agent, { sessionId: result.sessionId, runId: result.runId })
      assert.equal(cancelled.cancelled, true)
      const deadline = Date.now() + 60000
      let settled = null
      while (Date.now() < deadline) {
        const status = await h.service.status(h.exec.agent, {})
        const run = status.connections[0].runs.find(item => item.runId === result.runId)
        if (run && run.state !== 'running') { settled = run; break }
        await new Promise(resolve => setTimeout(resolve, 200))
      }
      assert.equal(settled !== null, true)
      assert.equal(['cancelled', 'end_turn', 'max_tokens', 'refusal'].includes(settled.stopReason), true, String(settled.stopReason))
    } else {
      assert.equal(result.state, 'completed', JSON.stringify(result))
      assert.equal(['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'].includes(result.stopReason), true)
    }
    assert.equal(result.summary.messageCount > 0, true)

    const children = await h.service.subagents(h.exec.agent, { sessionId: result.sessionId, action: 'list' })
    assert.equal(Array.isArray(children.children), true)

    const status = await h.service.status(h.exec.agent, { sessionId: result.sessionId })
    assert.equal(status.connections.length, 1)
    assert.equal(typeof status.connections[0].capabilities.protocolVersion, 'number')

    const updatesPage = await h.service.updates(h.exec.agent, { sessionId: result.sessionId, since: 0, limit: 50 })
    assert.equal(updatesPage.events.length > 0, true)
  } finally { await h.cleanup() }
})

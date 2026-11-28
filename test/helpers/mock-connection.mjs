/**
 * Test harness: a real mock ACP process wired through the plugin's own transport
 * and connection, so tests exercise the same code path production uses.
 * @module dsh-acpet/test/helpers
 */

import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createNodeSpawnAdapter, createProcessTransport } from '../../host/transport.js'
import { Connection } from '../../host/connection.js'
import { createTranscriptStore } from '../../host/transcript.js'

export const MOCK_AGENT = join(dirname(fileURLToPath(import.meta.url)), '..', 'mock', 'acp-mock-agent.mjs')

export const BASE_CONFIG = {
  connectTimeoutMs: 15000,
  requestTimeoutMs: 5000,
  promptWaitMs: 5000,
  maxPromptWaitMs: 60000,
  policy: {
    permissions: 'allow_once',
    fs: { read: true, write: true, strictRoots: true, maxBytes: 1048576 },
    terminal: { enabled: true, maxSessions: 4, maxBytes: 262144 },
    elicit: 'cancel',
  },
  limits: { maxSessionsPerConnection: 8, maxEventsPerSession: 500, maxEventBytes: 65536, maxTranscriptBytes: 262144 },
}

/**
 * Start a mock agent and open a connection to it.
 * @param {{profile?: string, scenario?: string, cwd?: string, config?: object}} options - mock behaviour.
 * @returns {Promise<{connection: object, transcript: object, cwd: string, stop: Function}>}
 */
export async function startMock({ profile = 'full', scenario = 'default', cwd, config = {} } = {}) {
  const workspace = cwd ?? await mkdtemp(join(tmpdir(), 'acpet-test-'))
  const transcript = createTranscriptStore({ maxEvents: 500, maxEventBytes: 65536, maxTranscriptBytes: 262144 })
  const spawn = createNodeSpawnAdapter()
  const inbox = []
  let connection = null
  const transport = createProcessTransport({
    spawn,
    command: process.execPath,
    args: [MOCK_AGENT],
    cwd: workspace,
    env: { ...process.env, MOCK_PROFILE: profile, MOCK_SCENARIO: scenario, MOCK_CWD: workspace },
    graceMs: 1000,
    onLine: line => { if (connection) connection.rpc.receive(line); else inbox.push(line) },
  })
  connection = new Connection({
    id: 'test-conn',
    target: { id: 'mock', command: process.execPath, args: [MOCK_AGENT] },
    transport,
    transcript,
    config: { ...BASE_CONFIG, ...config, policy: { ...BASE_CONFIG.policy, ...(config.policy ?? {}) } },
    spawn,
    fingerprint: 'sha256:test',
  })
  for (const line of inbox.splice(0)) connection.rpc.receive(line)
  await connection.initialize()
  return {
    connection,
    transcript,
    cwd: workspace,
    stop: async () => {
      await connection.close()
      await Promise.race([Promise.resolve(connection.exitPromise).catch(() => {}), new Promise(resolve => setTimeout(resolve, 2000))])
      // Windows keeps a directory busy while the child still has it as its cwd.
      await new Promise(resolve => setTimeout(resolve, 80))
      await rm(workspace, { recursive: true, force: true }).catch(() => {})
    },
  }
}

/** Wait until a predicate is true, bounded. */
export async function until(predicate, timeoutMs = 5000, stepMs = 20) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true
    await new Promise(resolve => setTimeout(resolve, stepMs))
  }
  throw new Error('condition not met within ' + timeoutMs + 'ms')
}

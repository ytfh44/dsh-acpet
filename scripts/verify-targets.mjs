#!/usr/bin/env node
/**
 * Production-shaped target verification: resolve and start each configured
 * target exactly as the plugin does (no ctx.subprocess, so bare PATH names are
 * whatever this process would spawn), and report which candidate actually ran.
 *
 * Usage: node scripts/verify-targets.mjs
 */
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTranscriptStore } from '../host/transcript.js'
import { createRegistry } from '../host/registry.js'
import { createNodeSpawnAdapter } from '../host/transport.js'
import { homedir } from 'node:os'

const TARGETS = [
  { id: 'omp', command: 'omp', args: ['acp'], title: 'oh-my-pi', candidates: [join(homedir(), '.bun', 'bin', 'omp.exe')] },
  {
    id: 'opencode',
    command: 'opencode',
    args: ['acp'],
    title: 'opencode',
    candidates: [
      join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
      join(homedir(), '.bun', 'bin', 'opencode.exe'),
    ],
  },
]

const workspace = await mkdtemp(join(tmpdir(), 'acpet-verify-'))
const transcript = createTranscriptStore({})
const ctx = { workingDirectory: { defaultDirectory: workspace, get: () => workspace } }
const config = {
  targets: TARGETS,
  defaultTarget: 'omp',
  connectTimeoutMs: 30000,
  requestTimeoutMs: 60000,
  policy: { permissions: 'allow_once', fs: { read: true, write: true, strictRoots: true }, terminal: { enabled: true } },
  limits: { maxSessionsPerConnection: 4 },
}
const registry = createRegistry({ ctx, config, transcript, spawn: createNodeSpawnAdapter() })
const results = []
try {
  for (const target of TARGETS) {
    const availability = await registry.availability(target)
    try {
      const opened = await registry.connect({ target: target.id, cwd: workspace })
      results.push({
        target: target.id,
        resolved: opened.resolved,
        attempts: opened.attempts ?? [],
        protocolVersion: opened.connection.capability?.protocolVersion ?? null,
        agentInfo: opened.connection.capability?.agentInfo ?? null,
        availability: { available: availability.available, resolved: availability.resolved, error: availability.error },
      })
    } catch (error) {
      results.push({ target: target.id, error: String(error?.message ?? error), code: error?.code, attempts: error?.details?.attempts ?? [], availability })
    }
  }
} finally {
  await registry.disposeAll().catch(() => {})
}
process.stdout.write(JSON.stringify({ workspace, results }, null, 2) + '\n')
process.exit(results.every(item => item.protocolVersion === 1) ? 0 : 1)

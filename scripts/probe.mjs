#!/usr/bin/env node
/**
 * Standalone capability probe against real ACP servers.
 *
 * Usage: node scripts/probe.mjs [--target omp|opencode] [--depth declare|shallow|full] [--deep] [--cwd PATH]
 * Prints the probe report as JSON and writes reports/probe-<target>.json.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createTranscriptStore } from '../host/transcript.js'
import { createRegistry } from '../host/registry.js'
import { createProber } from '../host/prober.js'
import { createNodeSpawnAdapter } from '../host/transport.js'
import { resolveExecutable, candidatesFor, verifyExecutable } from './resolve-executable.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const reports = join(here, '..', 'reports')

const argv = process.argv.slice(2)
const option = (name, fallback) => {
  const index = argv.indexOf('--' + name)
  return index === -1 ? fallback : argv[index + 1]
}
const flag = name => argv.includes('--' + name)

import { homedir } from 'node:os'

const TARGETS = {
  omp: { command: 'omp', args: ['acp'], env: {}, candidates: [join(homedir(), '.bun', 'bin', 'omp.exe')] },
  opencode: {
    command: 'opencode',
    args: ['acp'],
    env: {},
    candidates: [
      join(homedir(), 'AppData', 'Roaming', 'npm', 'node_modules', '@opencode', 'cli', 'bin', 'opencode.exe'),
      join(homedir(), '.bun', 'bin', 'opencode.exe'),
    ],
  },
}

async function main() {
  const wanted = option('target', 'omp')
  const depth = option('depth', 'shallow')
  const cwd = option('cwd', join(here, '..', '.probe-workspace'))
  await mkdir(cwd, { recursive: true })
  const spec = TARGETS[wanted]
  if (!spec) throw new Error('unknown target ' + wanted + ' (use omp or opencode)')

  const attempts = []
  let resolved = null
  for (const candidate of [spec.command, ...(spec.candidates ?? [])]) {
    let path
    try {
      path = candidate.includes('/') || candidate.includes('\\') ? candidate : await resolveExecutable(candidate)
    } catch (error) {
      attempts.push({ candidate, ok: false, detail: String(error) })
      continue
    }
    const verdict = await verifyExecutable(path)
    attempts.push({ candidate: path, ok: verdict.ok, detail: verdict.detail })
    if (verdict.ok) { resolved = path; break }
  }
  if (!resolved) {
    throw new Error('no working executable for ' + wanted + '; attempts: ' + JSON.stringify(attempts) + '\ncandidates: ' + (await candidatesFor(spec.command)).join(', '))
  }

  const transcript = createTranscriptStore({ maxEvents: 4000, maxEventBytes: 262144 })
  const ctx = { workingDirectory: { defaultDirectory: cwd, get: () => cwd } }
  const config = {
    targets: [{ id: wanted, command: resolved, args: spec.args, title: wanted, env: spec.env }],
    defaultTarget: wanted,
    connectTimeoutMs: 30000,
    requestTimeoutMs: 60000,
    dataDir: 'dsh-acpet-data',
    probe: { defaultDepth: depth, staleAfterMs: 3600000, deepTimeoutMs: 120000 },
    policy: {
      permissions: 'allow_once',
      fs: { read: true, write: true, strictRoots: true, maxBytes: 1048576 },
      terminal: { enabled: true, maxSessions: 2, maxBytes: 262144 },
      elicit: 'cancel',
    },
    limits: { maxSessionsPerConnection: 8, maxEventsPerSession: 4000, maxEventBytes: 262144, maxTranscriptBytes: 2097152 },
  }
  const registry = createRegistry({ ctx, config, transcript, spawn: createNodeSpawnAdapter() })
  const prober = createProber({ registry, transcript, config })
  const started = Date.now()
  const result = await prober.probe({ target: wanted, depth, deep: flag('deep'), refresh: flag('refresh'), cwd })
  const report = { ...result, resolved, executableAttempts: attempts, durationMs: Date.now() - started, at: new Date().toISOString() }
  await mkdir(reports, { recursive: true })
  await writeFile(join(reports, 'probe-' + wanted + '.json'), JSON.stringify(report, null, 2), 'utf8')
  await registry.disposeAll()
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  process.exit(0)
}

main().catch(async error => {
  process.stderr.write('probe failed: ' + (error?.stack ?? String(error)) + '\n')
  process.exit(1)
})
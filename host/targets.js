/**
 * Configured ACP targets: this host's built-in defaults and the one normal
 * form every consumer works with.
 *
 * The fallback defaults name real executables on this machine; they are a
 * runtime convenience, not schema defaults, because a profile may configure
 * its own targets and every other host has different paths.
 * @module dsh-acpet/targets
 */

import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Targets known to work on this host, with ordered fallbacks: a bare PATH name
 * may resolve to a broken shim (a bun bin that lost its remap does), so the
 * real package paths are listed after the plain names.
 * @returns {object[]} default target definitions.
 */
export function defaultTargets() {
  return [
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
}

/**
 * Normalize raw configured targets into the shape the registry consumes.
 *
 * Entries without an id or a command cannot be started, and duplicate ids
 * would silently shadow each other, so those are dropped here rather than
 * later. Everything else is copied defensively: the config value may be a
 * volatile ref's snapshot and must not be mutated in place.
 * @param {unknown} list - raw `targets` config value.
 * @returns {object[]} normalized targets, in configured order.
 */
export function normalizeTargets(list) {
  const seen = new Set()
  const targets = []
  for (const entry of Array.isArray(list) ? list : []) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const id = String(entry.id ?? '').trim()
    const command = String(entry.command ?? '').trim()
    if (!id || !command || seen.has(id)) continue
    seen.add(id)
    const env = {}
    if (entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)) {
      for (const [key, value] of Object.entries(entry.env)) {
        if (typeof value === 'string') env[key] = value
      }
    }
    targets.push({
      id,
      command,
      args: Array.isArray(entry.args) ? entry.args.map(value => String(value)) : [],
      candidates: Array.isArray(entry.candidates) ? entry.candidates.map(value => String(value)) : [],
      title: entry.title === undefined || entry.title === null ? id : String(entry.title),
      env,
    })
  }
  return targets
}

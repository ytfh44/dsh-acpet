/**
 * Access policy for what an external agent may do through this client.
 *
 * The client is the boundary: it decides which files the agent reads, where
 * terminals run, and how permission requests are answered. Rules live here so
 * no handler invents its own, and refusal is explicit — a path outside the
 * session root set is rejected, never silently skipped.
 * @module dsh-acpet/policy
 */

import { isAbsolute, resolve, sep } from 'node:path'

/** Permission modes understood by the client. */
export const PERMISSION_MODE = {
  ALLOW_ONCE: 'allow_once',
  ALLOW_ALWAYS: 'allow_always',
  DENY: 'deny',
  ASK: 'ask',
}

/**
 * Canonical absolute form used for containment checks.
 * Windows comparison is case-insensitive because the filesystem is.
 * @param {string} path - any path.
 * @returns {string}
 */
export function canonicalPath(path) {
  const absolute = resolve(String(path))
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

/**
 * Resolve the root set an agent session may touch.
 * @param {{cwd?: string|null, additionalDirectories?: string[]|null}} session - session facts.
 * @returns {{cwd: string|null, roots: string[]}}
 */
export function rootSetOf(session) {
  const cwd = typeof session?.cwd === 'string' && session.cwd.length > 0 ? resolve(session.cwd) : null
  const roots = []
  if (cwd) roots.push(cwd)
  for (const directory of session?.additionalDirectories ?? []) {
    if (typeof directory === 'string' && directory.length > 0) roots.push(resolve(directory))
  }
  return { cwd, roots }
}

/**
 * Is `target` inside one of `roots`? Equal paths count as inside.
 * @param {string[]} roots - absolute directories.
 * @param {string} target - candidate absolute path.
 * @returns {boolean}
 */
export function isWithinRoots(roots, target) {
  if (!Array.isArray(roots) || roots.length === 0) return false
  const candidate = canonicalPath(target)
  return roots.some(root => {
    const base = canonicalPath(root)
    if (candidate === base) return true
    const prefix = base.endsWith(sep) ? base : base + sep
    return candidate.startsWith(prefix)
  })
}

/**
 * Choose an answer for one ACP permission request.
 * @param {object[]} options - ACP PermissionOption values.
 * @param {string} mode - one of {@link PERMISSION_MODE}.
 * @returns {{kind: 'selected'|'cancelled'|'ask', optionId: string|null}}
 */
export function decidePermission(options, mode) {
  const list = Array.isArray(options) ? options : []
  if (mode === PERMISSION_MODE.ASK) return { kind: 'ask', optionId: null }
  const byKind = kind => list.find(option => option?.kind === kind)?.optionId ?? null
  if (mode === PERMISSION_MODE.DENY) {
    const reject = byKind('reject_once') ?? byKind('reject_always')
    return reject ? { kind: 'selected', optionId: reject } : { kind: 'cancelled', optionId: null }
  }
  const allow = mode === PERMISSION_MODE.ALLOW_ALWAYS
    ? (byKind('allow_always') ?? byKind('allow_once'))
    : (byKind('allow_once') ?? byKind('allow_always'))
  return allow ? { kind: 'selected', optionId: allow } : { kind: 'cancelled', optionId: null }
}

/**
 * Split text into the requested 1-based line window.
 * @param {string} text - full file text.
 * @param {number|undefined} line - 1-based first line.
 * @param {number|undefined} limit - maximum lines.
 * @returns {string}
 */
export function windowLines(text, line, limit) {
  if (line === undefined && limit === undefined) return text
  const lines = text.split('\n')
  const start = Math.max(0, (line ?? 1) - 1)
  const end = limit === undefined ? lines.length : Math.min(lines.length, start + Math.max(0, limit))
  return lines.slice(start, end).join('\n')
}

/**
 * Scope: what a dog is allowed to touch, and how a tool call is judged.
 *
 * A scope is structured facts, not prose: `paths` bounds writes, `allowCommands`
 * bounds execution. An omitted list means "not bounded" — the walker then has
 * nothing to classify as out of scope, which is stated rather than guessed.
 * @module dsh-acpet/walker/scope
 */

/** Path kinds that produce a write. */
const WRITE_KINDS = new Set(['edit', 'write', 'delete', 'move', 'create'])
/** Path kinds that execute a command. */
const EXECUTE_KINDS = new Set(['execute', 'run', 'command'])

/**
 * Normalize a caller-supplied scope.
 * @param {unknown} scope - `{ paths?, allowCommands? }`.
 * @param {string} [dogCwd] - fallback root when `paths` is omitted.
 * @returns {{paths: string[], allowCommands: string[]|null}} normalized scope.
 */
export function normalizeScope(scope, dogCwd) {
  const value = scope !== null && typeof scope === 'object' ? scope : {}
  const paths = Array.isArray(value.paths)
    ? value.paths.filter(item => typeof item === 'string' && item.length > 0).map(normalizePath)
    : (typeof dogCwd === 'string' && dogCwd.length > 0 ? [normalizePath(dogCwd)] : [])
  const allowCommands = Array.isArray(value.allowCommands)
    ? value.allowCommands.filter(item => typeof item === 'string' && item.trim().length > 0).map(item => item.trim())
    : null
  return { paths, allowCommands }
}

/** Windows-friendly comparison: drive letter and separators folded, trailing slash dropped. */
export function normalizePath(input) {
  let value = String(input).replace(/\\/g, '/')
  if (/^[a-zA-Z]:/.test(value)) value = value[0].toLowerCase() + value.slice(1)
  value = value.replace(/\/+$/, '')
  return value
}

/**
 * Containment that refuses prefix lookalikes (`/repo` vs `/repo-other`).
 * @param {string} root - normalized root path.
 * @param {string} target - normalized candidate.
 * @returns {boolean}
 */
export function isWithin(root, target) {
  const base = normalizePath(root)
  const candidate = normalizePath(target)
  return candidate === base || candidate.startsWith(base + '/')
}

/** Pull file paths a tool call mentions, from either locations or raw input. */
export function pathsOf(toolCall) {
  const found = []
  const locations = Array.isArray(toolCall?.locations) ? toolCall.locations : []
  for (const location of locations) {
    if (location && typeof location.path === 'string') found.push(location.path)
  }
  const raw = toolCall?.rawInput ?? toolCall?.raw_input ?? null
  if (raw && typeof raw === 'object') {
    for (const key of ['file_path', 'filePath', 'path', 'target_file', 'targetFile']) {
      if (typeof raw[key] === 'string') found.push(raw[key])
    }
  }
  return found
}

/** A command a tool call would run, when it has one. */
export function commandOf(toolCall) {
  const raw = toolCall?.rawInput ?? toolCall?.raw_input ?? null
  if (!raw || typeof raw !== 'object') return null
  for (const key of ['command', 'cmd', 'shell', 'script']) {
    if (typeof raw[key] === 'string' && raw[key].trim().length > 0) return raw[key].trim()
  }
  return null
}

/** The ACP tool kind, normalized to lowercase. */
export function kindOf(toolCall) {
  const kind = typeof toolCall?.kind === 'string' ? toolCall.kind.toLowerCase() : ''
  if (kind.length > 0) return kind
  const title = typeof toolCall?.title === 'string' ? toolCall.title.toLowerCase() : ''
  for (const candidate of [...WRITE_KINDS, ...EXECUTE_KINDS]) {
    if (title.includes(candidate)) return candidate
  }
  return ''
}

/**
 * Judge one tool call against a scope.
 *
 * Only calls the scope can actually classify are judged: a read, a fetch, or a
 * call with no path and no command yields `outside: false` with a reason, so a
 * walker is never told "out of scope" for something the scope does not cover.
 * @param {object} toolCall - ACP `tool_call` update payload.
 * @param {{paths: string[], allowCommands: string[]|null}} scope - normalized scope.
 * @returns {{outside: boolean, reason: string|null, detail: string|null}}
 */
export function judgeToolCall(toolCall, scope) {
  const kind = kindOf(toolCall)
  if (WRITE_KINDS.has(kind)) {
    const paths = pathsOf(toolCall)
    if (paths.length === 0) return { outside: false, reason: null, detail: null }
    const violates = paths.filter(path => !scope.paths.some(root => isWithin(root, path)))
    if (violates.length > 0) {
      return { outside: true, reason: 'write outside scope', detail: violates.join(', ') }
    }
    return { outside: false, reason: null, detail: null }
  }
  if (EXECUTE_KINDS.has(kind)) {
    const command = commandOf(toolCall)
    if (command === null || scope.allowCommands === null) return { outside: false, reason: null, detail: null }
    const allowed = scope.allowCommands.some(prefix => command.startsWith(prefix))
    return allowed
      ? { outside: false, reason: null, detail: null }
      : { outside: true, reason: 'command outside allowlist', detail: command }
  }
  return { outside: false, reason: null, detail: null }
}

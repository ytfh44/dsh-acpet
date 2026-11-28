/**
 * The client half of ACP: answering the requests an agent sends to us.
 *
 * These methods are the trust boundary in the other direction — the agent asks
 * us for files, terminals and permissions, and this module decides what it gets.
 * Unsupported methods are refused with `-32601` so an agent never believes a
 * capability exists that we do not implement.
 * @module dsh-acpet/client-handlers
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, dirname, resolve } from 'node:path'
import { RpcError, RPC_CODE } from './errors.js'
import { decidePermission, isWithinRoots, windowLines, PERMISSION_MODE } from './policy.js'

/** Methods this client honestly implements. */
export const CLIENT_METHODS = [
  'session/request_permission',
  'fs/read_text_file',
  'fs/write_text_file',
  'terminal/create',
  'terminal/output',
  'terminal/wait_for_exit',
  'terminal/kill',
  'terminal/release',
  'elicitation/create',
]

/**
 * Build the inbound method dispatcher for one connection.
 * @param {object} options - collaborators.
 * @param {object} options.policy - effective policy (permissions, fs, terminal, elicit).
 * @param {(spec: object) => object} options.spawn - process adapter for terminals.
 * @param {(sessionId: string) => {cwd: string|null, roots: string[]}|null} options.rootsFor - effective root set.
 * @param {(request: object) => Promise<object>} options.ask - suspension for 'ask' policy modes.
 * @param {(notice: object) => void} [options.onNotice] - transcript/diagnostic sink.
 * @param {{maxBytes?: number}} [options.limits] - I/O bounds.
 */
export function createClientHandlers({ policy, spawn, rootsFor, ask, onNotice, limits = {} }) {
  const terminals = new Map()
  const maxBytes = limits.maxBytes ?? 1048576
  const terminalLimits = { maxSessions: policy?.terminal?.maxSessions ?? 4, maxBytes: policy?.terminal?.maxBytes ?? 262144 }
  let terminalCounter = 0

  const requireRoots = sessionId => {
    const set = rootsFor(sessionId)
    if (set === null || set.roots.length === 0) {
      throw new RpcError(RPC_CODE.INVALID_PARAMS, 'unknown session ' + sessionId + ': no workspace root is known', { sessionId })
    }
    return set
  }

  const checkPath = (sessionId, path) => {
    if (typeof path !== 'string' || !isAbsolute(path)) {
      throw new RpcError(RPC_CODE.INVALID_PARAMS, 'path must be absolute: ' + String(path))
    }
    const set = requireRoots(sessionId)
    if (policy?.fs?.strictRoots !== false && !isWithinRoots(set.roots, path)) {
      throw new RpcError(RPC_CODE.INVALID_PARAMS, 'path is outside the session root set: ' + path)
    }
    return set
  }

  const truncate = (text, limit) => {
    if (text.length <= limit) return { text, truncated: false }
    return { text: text.slice(text.length - limit), truncated: true }
  }

  const createTerminal = params => {
    if (policy?.terminal?.enabled === false) {
      throw new RpcError(RPC_CODE.METHOD_NOT_FOUND, 'terminal capability is disabled by client policy')
    }
    if (terminals.size >= terminalLimits.maxSessions) {
      throw new RpcError(RPC_CODE.INVALID_PARAMS, 'terminal limit reached (' + terminalLimits.maxSessions + ')')
    }
    const cwd = params.cwd ? params.cwd : requireRoots(params.sessionId).cwd
    if (typeof cwd !== 'string' || !isAbsolute(cwd)) throw new RpcError(RPC_CODE.INVALID_PARAMS, 'terminal cwd must be absolute')
    const set = requireRoots(params.sessionId)
    if (policy?.fs?.strictRoots !== false && !isWithinRoots(set.roots, cwd)) {
      throw new RpcError(RPC_CODE.INVALID_PARAMS, 'terminal cwd is outside the session root set: ' + cwd)
    }
    const env = {}
    for (const item of params.env ?? []) {
      if (typeof item?.name === 'string' && typeof item.value === 'string') env[item.name] = item.value
    }
    terminalCounter += 1
    const terminalId = 'term-' + terminalCounter
    const handle = spawn({ command: params.command, args: params.args ?? [], cwd, env, graceMs: 2000 })
    const state = { terminalId, sessionId: params.sessionId, command: params.command, cwd, output: '', truncated: false, exitStatus: null, handle }
    handle.stdout?.on('data', chunk => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      const merged = state.output + text
      const clipped = truncate(merged, terminalLimits.maxBytes)
      state.output = clipped.text
      state.truncated = state.truncated || clipped.truncated
    })
    handle.stderr?.on('data', chunk => {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      const merged = state.output + text
      const clipped = truncate(merged, terminalLimits.maxBytes)
      state.output = clipped.text
      state.truncated = state.truncated || clipped.truncated
    })
    Promise.resolve(handle.done).then(outcome => {
      state.exitStatus = { exitCode: outcome?.code ?? null, signal: outcome?.signal ?? null }
    })
    state.exitPromise = Promise.resolve(handle.done)
    terminals.set(terminalId, state)
    return terminalId
  }

  return {
    /** Bounded terminal ids still alive (for status output). */
    terminals() {
      return [...terminals.values()].map(state => ({ terminalId: state.terminalId, sessionId: state.sessionId, command: state.command, exitStatus: state.exitStatus }))
    },
    /** Terminate every terminal owned by this connection. */
    dispose() {
      for (const state of terminals.values()) {
        try { state.handle.terminate?.() } catch { /* already gone */ }
      }
      terminals.clear()
    },
    /**
     * Dispatch one inbound request.
     * @param {string} method - ACP client method.
     * @param {unknown} params - request parameters.
     * @param {{id: unknown}} meta - inbound request identity.
     * @returns {Promise<object>} result payload.
     */
    async handle(method, params, meta) {
      const p = params ?? {}
      switch (method) {
        case 'session/request_permission': {
          const mode = policy?.permissions ?? PERMISSION_MODE.ALLOW_ONCE
          const decision = decidePermission(p.options, mode)
          if (decision.kind === 'ask') {
            const optionId = await ask({ kind: 'permission', sessionId: String(p.sessionId), requestId: meta.id, toolCall: p.toolCall, options: p.options })
            return { outcome: optionId === null ? { outcome: 'cancelled' } : { outcome: 'selected', optionId } }
          }
          return { outcome: decision.kind === 'selected' ? { outcome: 'selected', optionId: decision.optionId } : { outcome: 'cancelled' } }
        }
        case 'fs/read_text_file': {
          if (policy?.fs?.read === false) throw new RpcError(RPC_CODE.METHOD_NOT_FOUND, 'file reading is disabled by client policy')
          checkPath(p.sessionId, p.path)
          const text = await readFile(p.path, 'utf8')
          if (text.length > maxBytes) throw new RpcError(RPC_CODE.INVALID_PARAMS, 'file exceeds client read limit (' + maxBytes + ' bytes)')
          return { content: windowLines(text, p.line ?? undefined, p.limit ?? undefined) }
        }
        case 'fs/write_text_file': {
          if (policy?.fs?.write === false) throw new RpcError(RPC_CODE.METHOD_NOT_FOUND, 'file writing is disabled by client policy')
          checkPath(p.sessionId, p.path)
          if (typeof p.content !== 'string') throw new RpcError(RPC_CODE.INVALID_PARAMS, 'content must be a string')
          if (p.content.length > maxBytes) throw new RpcError(RPC_CODE.INVALID_PARAMS, 'content exceeds client write limit (' + maxBytes + ' bytes)')
          await mkdir(dirname(resolve(p.path)), { recursive: true })
          await writeFile(p.path, p.content, 'utf8')
          return {}
        }
        case 'terminal/create': {
          if (policy?.terminal?.enabled === false) throw new RpcError(RPC_CODE.METHOD_NOT_FOUND, 'terminal capability is disabled by client policy')
          return { terminalId: createTerminal(p) }
        }
        case 'terminal/output': {
          const state = terminals.get(String(p.terminalId))
          if (!state) throw new RpcError(RPC_CODE.RESOURCE_NOT_FOUND, 'unknown terminal ' + String(p.terminalId), { terminalId: p.terminalId })
          return { output: state.output, truncated: state.truncated, exitStatus: state.exitStatus }
        }
        case 'terminal/wait_for_exit': {
          const state = terminals.get(String(p.terminalId))
          if (!state) throw new RpcError(RPC_CODE.RESOURCE_NOT_FOUND, 'unknown terminal ' + String(p.terminalId), { terminalId: p.terminalId })
          const outcome = await state.exitPromise
          return { exitCode: outcome?.code ?? null, signal: outcome?.signal ?? null }
        }
        case 'terminal/kill': {
          const state = terminals.get(String(p.terminalId))
          if (!state) throw new RpcError(RPC_CODE.RESOURCE_NOT_FOUND, 'unknown terminal ' + String(p.terminalId), { terminalId: p.terminalId })
          state.handle.terminate?.()
          return {}
        }
        case 'terminal/release': {
          const state = terminals.get(String(p.terminalId))
          if (!state) throw new RpcError(RPC_CODE.RESOURCE_NOT_FOUND, 'unknown terminal ' + String(p.terminalId), { terminalId: p.terminalId })
          state.handle.terminate?.()
          terminals.delete(String(p.terminalId))
          return {}
        }
        case 'elicitation/create': {
          const mode = policy?.elicit ?? 'cancel'
          if (mode === 'ask') {
            const answer = await ask({ kind: 'elicitation', sessionId: String(p.sessionId ?? ''), requestId: meta.id, request: p })
            return answer
          }
          return { action: mode === 'decline' ? 'decline' : 'cancel' }
        }
        default:
          throw new RpcError(RPC_CODE.METHOD_NOT_FOUND, 'client does not implement ' + method)
      }
    },
  }
}

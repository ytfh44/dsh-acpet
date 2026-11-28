/**
 * JSON-RPC 2.0 peer over one line-delimited (NDJSON) channel.
 *
 * The client owns two invariants the spec leaves implicit:
 * - its own request ids are strings prefixed `c` so they can never collide with
 *   an agent that numbers its requests from 1;
 * - an inbound request id may only be outstanding once; a duplicate is answered
 *   with `-32600` instead of being confused with the first one.
 * @module dsh-acpet/jsonrpc
 */

import { AcpError, ACP_ERROR, RpcError } from './errors.js'

/**
 * Encode and correlate JSON-RPC traffic.
 */
export class JsonRpc {
  /**
   * @param {object} options - collaborator callbacks and limits.
   * @param {(message: object) => void} options.write - send one encoded message.
   * @param {(method: string, params: unknown, meta: {id: unknown}) => Promise<unknown>} [options.onRequest] - inbound request handler.
   * @param {(method: string, params: unknown) => void} [options.onNotification] - inbound notification handler.
   * @param {(diagnostic: object) => void} [options.onDiagnostic] - protocol irregularities.
   * @param {number} [options.requestTimeoutMs] - default per-request timeout.
   */
  constructor({ write, onRequest, onNotification, onDiagnostic, requestTimeoutMs = 60000 }) {
    this.write = write
    this.onRequest = onRequest
    this.onNotification = onNotification
    this.onDiagnostic = onDiagnostic ?? (() => {})
    this.requestTimeoutMs = requestTimeoutMs
    this.pending = new Map()
    this.inbound = new Set()
    this.counter = 0
    this.disposed = null
  }

  /** Number of outbound requests still waiting for a response. */
  get pendingCount() {
    return this.pending.size
  }

  /** Next outbound request id. */
  nextId() {
    this.counter += 1
    return 'c' + this.counter
  }

  /**
   * Send one request and await its result.
   * @param {string} method - ACP method name.
   * @param {unknown} [params] - request parameters.
   * @param {{timeoutMs?: number, signal?: AbortSignal}} [options] - timeout and cancellation.
   * @returns {Promise<any>} the peer's result value.
   */
  request(method, params, options = {}) {
    if (this.disposed) return Promise.reject(new AcpError(ACP_ERROR.DISCONNECTED, this.disposed))
    const id = this.nextId()
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs
    return new Promise((resolve, reject) => {
      const record = { id, method, resolve, reject, timer: null, onAbort: null }
      const settle = fn => value => {
        this.#drop(id)
        fn(value)
      }
      record.resolve = settle(resolve)
      record.reject = settle(reject)
      this.pending.set(id, record)
      if (timeoutMs > 0) {
        record.timer = setTimeout(() => {
          const error = new AcpError(ACP_ERROR.TIMEOUT, method + ' timed out after ' + timeoutMs + 'ms', { method, id })
          this.#drop(id)
          reject(error)
        }, timeoutMs)
        record.timer.unref?.()
      }
      const signal = options.signal
      if (signal) {
        if (signal.aborted) {
          this.#drop(id)
          reject(new AcpError(ACP_ERROR.FAILED, method + ' was aborted before dispatch', { method, id }))
          return
        }
        record.onAbort = () => {
          if (!this.pending.has(id)) return
          this.#drop(id)
          try { this.notify('$/cancel_request', { requestId: id }) } catch { /* the peer may already be gone */ }
          reject(new AcpError(ACP_ERROR.TIMEOUT, method + ' was cancelled by the caller', { method, id, cancelled: true }))
        }
        signal.addEventListener('abort', record.onAbort, { once: true })
      }
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  /**
   * Send one notification (no response expected).
   * @param {string} method - ACP method name.
   * @param {unknown} [params] - notification parameters.
   */
  notify(method, params) {
    if (this.disposed) throw new AcpError(ACP_ERROR.DISCONNECTED, this.disposed)
    this.write({ jsonrpc: '2.0', method, params })
  }

  /**
   * Answer one inbound request.
   * @param {unknown} id - the id the peer used.
   * @param {unknown} result - result payload.
   */
  respond(id, result) {
    if (this.disposed) return
    this.inbound.delete(keyOf(id))
    this.write({ jsonrpc: '2.0', id, result })
  }

  /**
   * Answer one inbound request with an error object.
   * @param {unknown} id - the id the peer used.
   * @param {number} code - JSON-RPC error code.
   * @param {string} message - error message.
   * @param {unknown} [data] - optional data.
   */
  respondError(id, code, message, data) {
    if (this.disposed) return
    this.inbound.delete(keyOf(id))
    this.write({ jsonrpc: '2.0', id, error: data === undefined ? { code, message } : { code, message, data } })
  }

  /**
   * Feed one decoded line; parse, correlate, dispatch.
   * @param {string} line - one non-empty NDJSON line.
   */
  receive(line) {
    let message
    try {
      message = JSON.parse(line)
    } catch {
      this.onDiagnostic({ kind: 'parse-error', line: String(line).slice(0, 512) })
      return
    }
    if (message === null || typeof message !== 'object' || Array.isArray(message)) {
      this.onDiagnostic({ kind: 'invalid-message', message: String(line).slice(0, 512) })
      return
    }
    if (message.id !== undefined && (Object.hasOwn(message, 'result') || Object.hasOwn(message, 'error'))) {
      this.#onResponse(message)
      return
    }
    if (typeof message.method === 'string' && message.id !== undefined) {
      this.#onRequest(message)
      return
    }
    if (typeof message.method === 'string') {
      this.#onNotification(message)
      return
    }
    this.onDiagnostic({ kind: 'invalid-message', message: String(line).slice(0, 512) })
  }

  #onResponse(message) {
    const record = this.pending.get(message.id)
    if (!record) {
      this.onDiagnostic({ kind: 'unmatched-response', id: message.id })
      return
    }
    if (Object.hasOwn(message, 'error') && message.error) {
      const error = message.error
      record.reject(new RpcError(error.code ?? -32603, error.message ?? 'peer error', error.data, record.method))
    } else {
      record.resolve(message.result)
    }
  }

  #onRequest(message) {
    const id = message.id
    const key = keyOf(id)
    if (this.inbound.has(key)) {
      this.respondError(id, -32600, 'Duplicate request id: ' + String(id))
      return
    }
    this.inbound.add(key)
    Promise.resolve()
      .then(() => this.onRequest?.(message.method, message.params, { id }))
      .then(result => this.respond(id, result ?? {}))
      .catch(error => {
        if (error instanceof RpcError) this.respondError(id, error.code, error.message, error.data)
        else if (error instanceof AcpError) this.respondError(id, error.code === ACP_ERROR.METHOD_UNSUPPORTED ? -32601 : -32603, error.message, error.details)
        else this.respondError(id, -32603, error instanceof Error ? error.message : String(error))
      })
  }

  #onNotification(message) {
    try { this.onNotification?.(message.method, message.params) } catch (error) {
      this.onDiagnostic({ kind: 'notification-handler-failed', method: message.method, error: String(error) })
    }
  }

  #drop(id) {
    const record = this.pending.get(id)
    if (!record) return undefined
    if (record.timer) clearTimeout(record.timer)
    if (record.onAbort) record.onAbort.remove?.()
    this.pending.delete(id)
    return record
  }

  /**
   * Terminate the peer: fail every pending request and ignore later traffic.
   * @param {string} [reason] - why the channel ended.
   */
  dispose(reason = 'connection closed') {
    if (this.disposed) return
    this.disposed = reason
    for (const [id, record] of this.pending) {
      if (record.timer) clearTimeout(record.timer)
      record.reject(new AcpError(ACP_ERROR.DISCONNECTED, reason, { method: record.method, id }))
    }
    this.pending.clear()
    this.inbound.clear()
  }
}

/** Stable map key for a JSON-RPC id (numbers and strings stay distinct). */
export function keyOf(id) {
  return typeof id + ':' + String(id)
}

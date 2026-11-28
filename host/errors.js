/**
 * Stable error vocabulary for the ACP client. Every expected failure throws an
 * AcpError carrying a `code` from ACP_ERROR so tool results stay machine
 * readable; `RpcError` is the wire shape a peer sent us.
 * @module dsh-acpet/errors
 */

/** Codes surfaced to the model; each names a distinct recovery action. */
export const ACP_ERROR = {
  TARGET_NOT_FOUND: 'ACP_TARGET_NOT_FOUND',
  UNAVAILABLE: 'ACP_UNAVAILABLE',
  SPAWN_FAILED: 'ACP_SPAWN_FAILED',
  PROTOCOL_MISMATCH: 'ACP_PROTOCOL_MISMATCH',
  AUTH_REQUIRED: 'ACP_AUTH_REQUIRED',
  METHOD_UNSUPPORTED: 'ACP_METHOD_UNSUPPORTED',
  SESSION_UNKNOWN: 'ACP_SESSION_UNKNOWN',
  RUN_CONFLICT: 'ACP_RUN_CONFLICT',
  RUN_TIMEOUT: 'ACP_RUN_TIMEOUT',
  DISCONNECTED: 'ACP_DISCONNECTED',
  PROBE_FAILED: 'ACP_PROBE_FAILED',
  TIMEOUT: 'ACP_TIMEOUT',
  CONNECTION_UNKNOWN: 'ACP_CONNECTION_UNKNOWN',
  INVALID_REQUEST: 'ACP_INVALID_REQUEST',
  ABORTED: 'ACP_ABORTED',
  FAILED: 'ACP_FAILED',
}

/** JSON-RPC / ACP numeric error codes this client classifies. */
export const RPC_CODE = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  CANCELLED: -32800,
  AUTH_REQUIRED: -32000,
  RESOURCE_NOT_FOUND: -32002,
}

/** A peer's JSON-RPC error, preserved verbatim for evidence. */
export class RpcError extends Error {
  /**
   * @param {number} code - JSON-RPC error code.
   * @param {string} message - peer-provided message.
   * @param {unknown} [data] - peer-provided data payload.
   * @param {string} [method] - method that failed.
   */
  constructor(code, message, data, method) {
    super(message)
    this.name = 'RpcError'
    this.code = code
    this.data = data
    this.method = method
  }
}

/** Domain failure with a stable code and optional structured details. */
export class AcpError extends Error {
  /**
   * @param {string} code - one of {@link ACP_ERROR}.
   * @param {string} message - human-readable explanation.
   * @param {Record<string, unknown>} [details] - structured diagnostics.
   */
  constructor(code, message, details) {
    super(message)
    this.name = 'AcpError'
    this.code = code
    this.details = details
  }
}

/**
 * Map a peer error onto the capability verdict vocabulary used by the prober.
 * @param {RpcError} error - failure returned by the agent.
 * @returns {'unsupported' | 'supported' | 'auth_required' | 'not_applicable' | 'error'}
 */
export function verdictOfError(error) {
  if (!(error instanceof Error)) return 'error'
  if (error.code === RPC_CODE.METHOD_NOT_FOUND) return 'unsupported'
  if (error.code === RPC_CODE.AUTH_REQUIRED) return 'auth_required'
  if (error.code === RPC_CODE.INVALID_PARAMS || error.code === RPC_CODE.RESOURCE_NOT_FOUND) return 'supported'
  if (error.code === RPC_CODE.CANCELLED) return 'supported'
  if (error.code === RPC_CODE.INTERNAL_ERROR) {
    // Some implementations answer an unknown method with -32603 instead of the
    // mandated -32601, and an unknown session with -32603 instead of -32002.
    // Trust the error text over the code, and keep the quirk in the evidence
    // instead of claiming the method works — or does not exist.
    const text = String(error.message ?? '') + ' ' + JSON.stringify(error.data ?? '')
    if (/unknown .*(method|ext)|method not found|not implemented|not supported|unsupported method|no such method/i.test(text)) return 'unsupported'
    if (/session not found|resource not found|no such session|does not exist|unknown session/i.test(text)) return 'supported'
    return 'error'
  }
  return 'error'
}

/**
 * Convert anything thrown into an AcpError, keeping RpcError codes intact.
 * @param {unknown} error - thrown value.
 * @param {string} [fallback] - code used for non-ACP failures.
 * @returns {AcpError}
 */
export function toAcpError(error, fallback = ACP_ERROR.FAILED) {
  if (error instanceof AcpError) return error
  if (error instanceof RpcError) {
    const code = error.code === RPC_CODE.AUTH_REQUIRED ? ACP_ERROR.AUTH_REQUIRED
      : error.code === RPC_CODE.METHOD_NOT_FOUND ? ACP_ERROR.METHOD_UNSUPPORTED
      : error.code === RPC_CODE.RESOURCE_NOT_FOUND ? ACP_ERROR.SESSION_UNKNOWN
      : fallback
    return new AcpError(code, error.message || 'ACP request failed', { rpcCode: error.code, data: error.data, method: error.method })
  }
  return new AcpError(fallback, error instanceof Error ? error.message : String(error))
}

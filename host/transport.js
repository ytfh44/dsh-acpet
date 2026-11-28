/**
 * stdio transport for ACP: line framing plus a spawn adapter seam.
 *
 * ACP requires NDJSON on stdin/stdout: one JSON object per line, no embedded
 * newlines, UTF-8. The decoder enforces the framing and reports an oversize
 * line instead of growing memory; the process wrapper owns stdin writes so the
 * JSON-RPC layer never touches a stream.
 * @module dsh-acpet/transport
 */

import { spawn as nodeSpawn } from 'node:child_process'
import { AcpError, ACP_ERROR } from './errors.js'

const DEFAULT_MAX_LINE_BYTES = 8 * 1024 * 1024

/**
 * Incremental NDJSON decoder.
 * @param {object} options - framing limits and sinks.
 * @param {(line: string) => void} options.onLine - one complete line.
 * @param {(warning: object) => void} [options.onWarn] - oversize or undecodable data.
 * @param {number} [options.maxLineBytes] - longest line retained.
 * @returns {{push: (chunk: Buffer|string) => void, flush: () => void}}
 */
export function createLineDecoder({ onLine, onWarn, maxLineBytes = DEFAULT_MAX_LINE_BYTES }) {
  let buffer = ''
  let dropped = false
  let bytes = 0
  return {
    push(chunk) {
      const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
      buffer += text
      bytes = buffer.length
      if (bytes > maxLineBytes && !buffer.includes('\n')) {
        if (!dropped) onWarn?.({ kind: 'oversize-line', bytes })
        dropped = true
        buffer = ''
        bytes = 0
        return
      }
      let index = buffer.indexOf('\n')
      while (index !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, '')
        buffer = buffer.slice(index + 1)
        if (line.length > 0) {
          if (dropped) { dropped = false } else onLine(line)
        }
        index = buffer.indexOf('\n')
      }
      bytes = buffer.length
    },
    flush() {
      if (buffer.length > 0) {
        const line = buffer.replace(/\r$/, '')
        buffer = ''
        if (line.length > 0 && !dropped) onLine(line)
      }
      dropped = false
    },
  }
}

/** Spawn adapter backed by the harness subprocess service (`ctx.subprocess`).
 *
 * The harness spec is `{ argv, cwd, stdio, graceMs, env }` — not a command plus
 * args — and its outcome names `exitCode` rather than `code`. Adapter here so
 * the transport and terminal handlers speak one shape.
 */
export function createHarnessSpawnAdapter(subprocess) {
  return spec => {
    const overrides = spec.env && Object.keys(spec.env).length > 0 ? spec.env : undefined
    const handle = subprocess.spawn({
      argv: [spec.command, ...(spec.args ?? [])],
      cwd: spec.cwd,
      ...(overrides === undefined ? {} : { env: overrides }),
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
      graceMs: spec.graceMs ?? 2000,
    })
    return {
      stdin: handle.stdin,
      stdout: handle.stdout,
      stderr: handle.stderr,
      done: Promise.resolve(handle.done).then(outcome => ({
        code: outcome?.exitCode ?? null,
        signal: outcome?.signal ?? null,
      })),
      terminate: () => { try { handle.terminate?.() } catch { /* already gone */ } },
    }
  }
}

/** Spawn adapter backed by node:child_process; used by tests and standalone scripts. */
export function createNodeSpawnAdapter() {
  return spec => {
    const child = nodeSpawn(spec.command, spec.args ?? [], {
      cwd: spec.cwd,
      env: spec.env ?? process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      done: new Promise(resolve => {
        child.once('error', error => resolve({ code: null, signal: null, error }))
        child.once('exit', (code, signal) => resolve({ code, signal, error: undefined }))
      }),
      terminate: () => {
        try { child.stdin.destroy(); child.kill('SIGTERM') } catch { /* already gone */ }
        setTimeout(() => { try { child.kill('SIGKILL') } catch { /* already gone */ } }, 1500).unref?.()
      },
    }
  }
}

/**
 * Own one ACP agent process and its stdio channel.
 * @param {object} options - process identity and sinks.
 * @param {(spec: object) => object} options.spawn - adapter over child_process or ctx.subprocess.
 * @param {string} options.command - executable path.
 * @param {string[]} [options.args] - argv.
 * @param {string} options.cwd - working directory.
 * @param {Record<string, string>} [options.env] - explicit environment.
 * @param {(line: string) => void} options.onLine - decoded stdout lines.
 * @param {(text: string) => void} [options.onStderr] - stderr text chunks.
 * @param {(outcome: object) => void} [options.onExit] - process exit facts.
 * @returns {{write: Function, close: Function, exitPromise: Promise<object>, stderrTail: Function, pid: number|null}}
 */
export function createProcessTransport({ spawn, command, args = [], cwd, env, graceMs = 2000, onLine, onStderr, onExit }) {
  const decoder = createLineDecoder({ onLine, onWarn: warning => onStderr?.('[transport] ' + JSON.stringify(warning)) })
  const handle = spawn({ command, args, cwd, env, graceMs })
  const stderrChunks = []
  let stderrBytes = 0
  let closed = false
  handle.stdout?.on('data', chunk => decoder.push(chunk))
  handle.stdout?.on('end', () => decoder.flush())
  handle.stdout?.on('error', error => onStderr?.('[stdout] ' + String(error?.message ?? error)))
  handle.stderr?.on('data', chunk => {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
    if (stderrBytes < 65536) {
      stderrChunks.push(text)
      stderrBytes += text.length
      onStderr?.(text)
    }
  })
  const exitPromise = Promise.resolve(handle.done).then(outcome => {
    closed = true
    onExit?.(outcome ?? {})
    return outcome ?? {}
  })
  return {
    pid: null,
    write(message) {
      if (closed) throw new AcpError(ACP_ERROR.DISCONNECTED, 'the ACP process is not running')
      const stdin = handle.stdin
      if (!stdin || stdin.destroyed) throw new AcpError(ACP_ERROR.DISCONNECTED, 'the ACP process stdin is closed')
      stdin.write(JSON.stringify(message) + '\n')
    },
    close() {
      if (closed) return
      closed = true
      decoder.flush()
      try { handle.stdin?.end() } catch { /* already closed */ }
      handle.terminate?.()
    },
    exitPromise,
    stderrTail(max = 4000) {
      const text = stderrChunks.join('').trim()
      return text.length > max ? text.slice(-max) : text
    },
  }
}

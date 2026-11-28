/**
 * The board's wire: one-time tickets, the SSE frames, and the two handlers.
 *
 * Nothing here is authenticated by the web server: every handler calls the
 * front door first (`authorize` wraps `ctx.connection.requestRejection`) and a
 * ticket then binds the stream to one session for its short lifetime.
 * @module dsh-acpet/kennel/stream
 */

/** Ticket lifetime; the stream is opened immediately after one is issued. */
export const TICKET_TTL_MS = 30000

/**
 * @param {object} [options] - clock and identifier source.
 * @returns {{issue: Function, consume: Function, size: Function}}
 */
export function createTickets({ now = () => Date.now(), mint } = {}) {
  const tickets = new Map()
  const create = mint ?? (() => {
    // 128 random bits, hex — enough that guessing is not the weak link.
    return Array.from({ length: 16 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join('')
  })
  const prune = at => {
    for (const [value, entry] of tickets) if (entry.expiresAt <= at) tickets.delete(value)
  }
  return {
    /** Mint a ticket bound to one session. */
    issue(sessionId, at = now()) {
      prune(at)
      const ticket = create()
      const expiresAt = at + TICKET_TTL_MS
      tickets.set(ticket, { sessionId: String(sessionId), expiresAt })
      return { ticket, expiresAt }
    },
    /** Consume a ticket; a wrong session or an expired one yields false. */
    consume(ticket, sessionId, at = now()) {
      prune(at)
      const entry = tickets.get(String(ticket ?? ''))
      if (!entry) return false
      if (entry.sessionId !== String(sessionId)) return false
      tickets.delete(String(ticket))
      return true
    },
    size() { return tickets.size },
  }
}

/** One SSE frame: an id for Last-Event-ID and a JSON body. */
export function frame(seq, type, payload) {
  return 'id: ' + seq + '\ndata: ' + JSON.stringify({ type, seq, ...payload }) + '\n\n'
}

/** A comment frame keeps intermediaries from closing an idle stream. */
export const HEARTBEAT = ': ping\n\n'

/**
 * Build the two HTTP handlers.
 * @param {object} options - pack service and authorization.
 * @returns {{ticket: Function, stream: Function, sockets: Set, dispose: Function}}
 */
export function createStreamHandlers({ service, tickets, authorize, viewerFor, decorate, heartbeatMs = 15000, now = () => Date.now() }) {
  const sockets = new Set()

  const reject = (res, rejection) => {
    res.writeHead(rejection.status ?? 401, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(rejection.message ?? 'unauthorized')
  }

  const ticket = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    try {
      const rejection = authorize?.(req)
      if (rejection) return reject(res, rejection)
      const url = new URL(req.url ?? '/', 'http://local')
      const sessionId = url.searchParams.get('session')
      if (!sessionId) {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('session is required')
        return
      }
      const issued = tickets.issue(sessionId)
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(issued))
    } catch (error) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
      res.end(String(error?.message ?? error))
    }
  }

  const stream = async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }
    try {
      const rejection = authorize?.(req)
      if (rejection) return reject(res, rejection)
      const url = new URL(req.url ?? '/', 'http://local')
      const sessionId = url.searchParams.get('session')
      const value = url.searchParams.get('ticket')
      if (!sessionId || !tickets.consume(value, sessionId)) {
        res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('invalid or expired ticket')
        return
      }
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      })
      sockets.add(res)
      res.write(': connected\n\n')
      let closed = false
      const viewer = viewerFor?.(sessionId) ?? null
      const decorator = typeof decorate === 'function' ? decorate : null
      const payloadOf = async () => {
        const snapshot = viewer
          ? await service.snapshotFor(viewer)
          : await service.snapshot({ session: { id: sessionId, header: { cwd: '' } } })
        if (decorator === null) return snapshot
        return {
          ...snapshot,
          heel: typeof service.heelEnabled === 'function' ? service.heelEnabled(sessionId) : null,
          own: snapshot.own.map(decorator),
          adoptable: snapshot.adoptable.map(decorator),
        }
      }
      const send = async (initial = false) => {
        if (closed) return
        try {
          const snapshot = await payloadOf()
          res.write(frame(snapshot.seq, initial ? 'snapshot' : 'delta', { payload: snapshot }))
        } catch (error) {
          res.write(': error ' + String(error?.message ?? error) + '\n\n')
        }
      }
      await send(true)
      const listener = () => { void send(false) }
      const unsubscribe = service.subscribe(listener)
      const beat = setInterval(() => { if (!closed) res.write(HEARTBEAT) }, heartbeatMs)
      beat.unref?.()
      const finish = () => {
        if (closed) return
        closed = true
        clearInterval(beat)
        unsubscribe()
        sockets.delete(res)
        try { res.end() } catch { /* already closed */ }
      }
      res.on('close', finish)
      res.on('error', finish)
    } catch (error) {
      try {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' })
        res.end(String(error?.message ?? error))
      } catch { /* the socket is already gone */ }
    }
  }

  return {
    ticket,
    stream,
    sockets,
    dispose() {
      for (const res of sockets) {
        try { res.destroy() } catch { /* already gone */ }
      }
      sockets.clear()
    },
  }
}

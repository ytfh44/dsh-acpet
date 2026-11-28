import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HEARTBEAT, TICKET_TTL_MS, createStreamHandlers, createTickets, frame } from '../../host/kennel/stream.js'

/** Response double that records what the handler wrote. */
function fakeResponse() {
  const chunks = []
  return {
    status: null,
    headers: null,
    chunks,
    closed: false,
    handlers: new Map(),
    writeHead(status, headers) { this.status = status; this.headers = headers ?? null },
    write(chunk) { chunks.push(String(chunk)) },
    end(chunk) { if (chunk !== undefined) chunks.push(String(chunk)); this.closed = true },
    destroy() { this.closed = true },
    on(event, handler) { this.handlers.set(event, handler) },
    once(event, handler) { this.handlers.set(event, handler) },
    emit(event) { this.handlers.get(event)?.() },
  }
}

const request = (url, method = 'GET') => ({ url, method, headers: {} })

function packService(overrides = {}) {
  const listeners = new Set()
  return {
    seq: 7,
    async snapshotFor() {
      return {
        seq: 7,
        own: [{ name: 'alpha_x', target: 'omp', state: 'running', ownerSessionId: 's1', cwd: '/w' }],
        adoptable: [],
        counts: { own: 1, running: 1, stopped: 0, dead: 0, adoptable: 0 },
      }
    },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    notify() { for (const listener of listeners) listener() },
    ...overrides,
  }
}

test('tickets are single use, session bound and short lived', () => {
  let at = 1000
  const tickets = createTickets({ now: () => at })
  const issued = tickets.issue('session-a')
  assert.equal(issued.expiresAt, 1000 + TICKET_TTL_MS)
  assert.equal(tickets.consume(issued.ticket, 'session-b'), false, 'a ticket belongs to one session')
  assert.equal(tickets.consume(issued.ticket, 'session-a'), true)
  assert.equal(tickets.consume(issued.ticket, 'session-a'), false, 'a ticket is consumed once')

  const late = tickets.issue('session-a')
  at += TICKET_TTL_MS + 1
  assert.equal(tickets.consume(late.ticket, 'session-a'), false, 'an expired ticket is refused')
})

test('frames carry an id, a type and the payload', () => {
  const text = frame(12, 'delta', { payload: { own: [] } })
  assert.match(text, /^id: 12\n/)
  assert.match(text, /\ndata: /)
  assert.ok(text.endsWith('\n\n'))
  const body = JSON.parse(text.split('data: ')[1])
  assert.equal(body.type, 'delta')
  assert.equal(body.seq, 12)
  assert.deepEqual(body.payload, { own: [] })
  assert.equal(HEARTBEAT, ': ping\n\n')
})

test('the ticket route refuses an unauthenticated caller', async () => {
  const handlers = createStreamHandlers({
    service: packService(),
    tickets: createTickets(),
    authorize: () => ({ status: 403, message: 'forbidden' }),
  })
  const res = fakeResponse()
  await handlers.ticket(request('/acpet/kennel/ticket?session=s1'), res)
  assert.equal(res.status, 403)
  assert.equal(res.closed, true)
})

test('the ticket route issues a ticket for a session', async () => {
  const handlers = createStreamHandlers({ service: packService(), tickets: createTickets(), authorize: () => undefined })
  const res = fakeResponse()
  await handlers.ticket(request('/acpet/kennel/ticket?session=s1'), res)
  assert.equal(res.status, 200)
  const body = JSON.parse(res.chunks.join(''))
  assert.equal(typeof body.ticket, 'string')
  assert.equal(body.ticket.length, 32)
})

test('the stream route rejects a wrong ticket and opens with a snapshot', async () => {
  const tickets = createTickets()
  const service = packService()
  const handlers = createStreamHandlers({
    service,
    tickets,
    authorize: () => undefined,
    viewerFor: sessionId => ({ sessionId, cwd: '/w' }),
  })

  const denied = fakeResponse()
  await handlers.stream(request('/acpet/kennel/stream?session=s1&ticket=nope'), denied)
  assert.equal(denied.status, 403)

  const issued = tickets.issue('s1')
  const res = fakeResponse()
  await handlers.stream(request('/acpet/kennel/stream?session=s1&ticket=' + issued.ticket), res)
  assert.equal(res.status, 200)
  assert.equal(res.headers['content-type'], 'text/event-stream')
  assert.equal(res.headers['cache-control'], 'no-cache, no-transform')
  const text = res.chunks.join('')
  assert.match(text, /^: connected\n\n/)
  assert.match(text, /id: 7\ndata: \{"type":"snapshot"/)

  // A pack change pushes a delta down the same stream.
  service.notify()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.match(res.chunks.join(''), /"type":"delta"/)

  // Closing the client releases its subscription and the socket.
  res.emit('close')
  assert.equal(handlers.sockets.size, 0)
  assert.equal(res.closed, true)
})

test('a non-GET request is refused without touching the pack', async () => {
  const handlers = createStreamHandlers({ service: packService(), tickets: createTickets(), authorize: () => undefined })
  for (const path of ['/acpet/kennel/ticket?session=s1', '/acpet/kennel/stream?session=s1&ticket=x']) {
    const res = fakeResponse()
    const handler = path.includes('stream') ? handlers.stream : handlers.ticket
    await handler(request(path, 'POST'), res)
    assert.equal(res.status, 405)
    assert.equal(res.headers.allow, 'GET, HEAD')
  }
})

test('dispose destroys every tracked socket', async () => {
  const tickets = createTickets()
  const handlers = createStreamHandlers({
    service: packService(),
    tickets,
    authorize: () => undefined,
    viewerFor: sessionId => ({ sessionId, cwd: '/w' }),
  })
  const issued = tickets.issue('s1')
  const res = fakeResponse()
  await handlers.stream(request('/acpet/kennel/stream?session=s1&ticket=' + issued.ticket), res)
  assert.equal(handlers.sockets.size, 1)
  handlers.dispose()
  assert.equal(res.closed, true)
  assert.equal(handlers.sockets.size, 0)
})

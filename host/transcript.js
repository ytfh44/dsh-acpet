/**
 * ACP session transcript: a bounded event log plus a derived projection.
 *
 * Two states are deliberately kept apart. The event log answers "what arrived,
 * in which order, under which sessionId" and backs `acp_updates` cursors; the
 * projection answers "what does this session look like now" with ACP's patch
 * semantics (subagent fields: omitted keeps, null clears, value replaces;
 * capabilities never merge). Keeping only the projection would lose unknown
 * update variants and ordering evidence; keeping only the log would make every
 * read re-implement the protocol.
 * @module dsh-acpet/transcript
 */

const DEFAULT_LIMITS = { maxEvents: 4000, maxEventBytes: 262144, maxTranscriptBytes: 2097152, maxItems: 200, maxStringLength: 32768 }

/** Deep-copy a JSON value with per-value caps, for bounded retention. */
export function trimJson(value, limits = DEFAULT_LIMITS, depth = 0) {
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string' && value.length > limits.maxStringLength) return value.slice(0, limits.maxStringLength) + '…[truncated ' + (value.length - limits.maxStringLength) + ' chars]'
    return value
  }
  if (depth >= 12) return '[truncated: depth]'
  if (Array.isArray(value)) {
    const items = value.slice(0, limits.maxItems).map(item => trimJson(item, limits, depth + 1))
    if (value.length > limits.maxItems) items.push('[truncated ' + (value.length - limits.maxItems) + ' items]')
    return items
  }
  const out = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === '_meta' && typeof item === 'object' && item !== null && JSON.stringify(item).length > 4096) {
      out[key] = '[truncated meta]'
      continue
    }
    out[key] = trimJson(item, limits, depth + 1)
  }
  return out
}

/** A single session's projection with append-only helpers. */
class SessionProjection {
  constructor(sessionId, limits) {
    this.limits = limits
    this.id = sessionId
    this.parentId = null
    this.unannounced = false
    this.cwd = null
    this.additionalDirectories = []
    this.title = null
    this.updatedAt = null
    this.messages = new Map()
    this.messageTail = { user: null, agent: null, thought: null }
    this.toolCalls = new Map()
    this.toolOrder = []
    this.plan = []
    this.plans = new Map()
    this.commands = []
    this.currentModeId = null
    this.configOptions = null
    this.usage = null
    this.notices = []
    this.compactions = new Map()
    this.children = new Map()
    this.sessionMessages = new Map()
    this.unknown = []
    this.seq = 0
    this.events = []
    this.droppedEvents = 0
    this.textBytes = 0
    this.truncated = false
  }

  #spend(bytes) {
    if (this.textBytes + bytes > this.limits.maxTranscriptBytes) {
      this.truncated = true
      return false
    }
    this.textBytes += bytes
    return true
  }

  appendMessage(kind, update) {
    const role = kind === 'user_message_chunk' ? 'user' : kind === 'agent_thought_chunk' ? 'thought' : 'agent'
    const content = update.content
    const text = content && content.type === 'text' ? content.text : ''
    let key = update.messageId !== undefined ? 'id:' + String(update.messageId) : this.messageTail[role]
    if (key === null || key === undefined) {
      key = role + ':' + this.seq
      this.messageTail[role] = key
    }
    this.messageTail[role] = key
    let message = this.messages.get(key)
    if (!message) {
      message = { id: key, messageId: update.messageId ?? null, role, content: [], text: '', truncated: false }
      this.messages.set(key, message)
    }
    if (!this.#spend(text.length)) {
      message.truncated = true
      return
    }
    message.text += text
    message.content.push(trimJson(content, this.limits))
  }

  upsertToolCall(update) {
    const id = String(update.toolCallId)
    let call = this.toolCalls.get(id)
    if (!call) {
      call = { toolCallId: id, title: null, name: null, kind: null, status: null, content: [], locations: [], rawInput: undefined, rawOutput: undefined }
      this.toolCalls.set(id, call)
      this.toolOrder.push(id)
    }
    for (const field of ['title', 'name', 'kind', 'status']) {
      if (update[field] !== undefined) call[field] = update[field]
    }
    if (update.content !== undefined) {
      call.content = Array.isArray(update.content) ? update.content.map(item => trimJson(item, this.limits)) : []
    }
    if (update.locations !== undefined) call.locations = Array.isArray(update.locations) ? update.locations.map(item => trimJson(item, this.limits)) : []
    if (update.rawInput !== undefined) call.rawInput = trimJson(update.rawInput, this.limits)
    if (update.rawOutput !== undefined) call.rawOutput = trimJson(update.rawOutput, this.limits)
  }

  patchChild(update) {
    const childId = String(update.sessionId)
    for (const field of ['title', 'description', 'cwd', 'additionalDirectories']) {
      if (!Object.hasOwn(update, field)) continue
      this.children.set(childId, this.children.get(childId) ?? { sessionId: childId })
      const record = this.children.get(childId)
      record[field] = update[field] === null ? null : trimJson(update[field], this.limits)
    }
    if (Object.hasOwn(update, 'capabilities')) {
      const record = this.children.get(childId) ?? { sessionId: childId }
      record.capabilities = update.capabilities === null || update.capabilities === undefined
        ? null
        : trimJson(update.capabilities, this.limits)
      this.children.set(childId, record)
    }
    if (Object.hasOwn(update, 'state')) {
      const record = this.children.get(childId) ?? { sessionId: childId }
      record.state = update.state === null ? null : trimJson(update.state, this.limits)
      this.children.set(childId, record)
    }
    this.children.set(childId, this.children.get(childId) ?? { sessionId: childId })
  }

  sessionMessage(update) {
    const id = String(update.messageId)
    let record = this.sessionMessages.get(id)
    if (!record) {
      record = { messageId: id, senderSessionId: null, recipientSessionId: null, senderMessageId: null, recipientMessageId: null, content: [], text: '' }
      this.sessionMessages.set(id, record)
    }
    for (const field of ['senderSessionId', 'recipientSessionId', 'senderMessageId', 'recipientMessageId']) {
      if (!Object.hasOwn(update, field)) continue
      record[field] = update[field] === null ? null : String(update[field])
    }
    if (update.content !== undefined) {
      record.content = Array.isArray(update.content) ? update.content.map(item => trimJson(item, this.limits)) : []
      record.text = ''
      for (const item of record.content) if (item?.type === 'text') record.text += item.text ?? ''
    }
  }

  sessionMessageChunk(update) {
    const id = String(update.messageId)
    let record = this.sessionMessages.get(id)
    if (!record) {
      record = { messageId: id, senderSessionId: null, recipientSessionId: null, senderMessageId: null, recipientMessageId: null, content: [], text: '' }
      this.sessionMessages.set(id, record)
    }
    const content = update.content
    if (!content) return
    const text = content.type === 'text' ? content.text ?? '' : ''
    if (!this.#spend(text.length)) return
    record.content.push(trimJson(content, this.limits))
    record.text += text
  }

  apply(update) {
    const kind = typeof update?.sessionUpdate === 'string' ? update.sessionUpdate : 'unknown'
    switch (kind) {
      case 'user_message_chunk':
      case 'agent_message_chunk':
      case 'agent_thought_chunk':
        this.appendMessage(kind, update)
        break
      case 'tool_call':
      case 'tool_call_update':
        this.upsertToolCall(update)
        break
      case 'plan':
        this.plan = Array.isArray(update.entries) ? update.entries.map(item => trimJson(item, this.limits)) : []
        break
      case 'plan_update': {
        const id = String(update.planId ?? 'plan')
        this.plans.set(id, trimJson(update, this.limits))
        break
      }
      case 'plan_removed':
        this.plans.delete(String(update.planId ?? 'plan'))
        break
      case 'available_commands_update':
        this.commands = Array.isArray(update.availableCommands) ? update.availableCommands.map(item => trimJson(item, this.limits)) : []
        break
      case 'current_mode_update':
        this.currentModeId = update.currentModeId ?? null
        break
      case 'config_option_update':
        this.configOptions = Array.isArray(update.configOptions) ? update.configOptions.map(item => trimJson(item, this.limits)) : null
        break
      case 'session_info_update':
        if (Object.hasOwn(update, 'title')) this.title = update.title ?? null
        if (Object.hasOwn(update, 'updatedAt')) this.updatedAt = update.updatedAt ?? null
        break
      case 'usage_update':
        this.usage = { used: update.used ?? null, size: update.size ?? null, cost: update.cost ?? null }
        break
      case 'notice':
        this.notices.push(trimJson({ severity: update.severity ?? 'info', title: update.title ?? '', description: update.description ?? null }, this.limits))
        if (this.notices.length > 50) this.notices.shift()
        break
      case 'compaction_update':
      case 'compaction_summary_chunk':
        this.compactions.set(String(update.compactionId ?? 'compaction'), trimJson(update, this.limits))
        break
      case 'subagent_update':
        this.patchChild(update)
        break
      case 'session_message':
        this.sessionMessage(update)
        break
      case 'session_message_chunk':
        this.sessionMessageChunk(update)
        break
      default:
        this.unknown.push({ kind, payload: trimJson(update, this.limits) })
        if (this.unknown.length > 50) this.unknown.shift()
        break
    }
    return kind
  }

  record(kind, payload, at) {
    this.seq += 1
    const event = { seq: this.seq, sessionId: this.id, kind, at, payload: trimJson(payload, this.limits) }
    this.events.push(event)
    if (this.events.length > this.limits.maxEvents) {
      this.events.shift()
      this.droppedEvents += 1
    }
    return event
  }

  view() {
    return {
      sessionId: this.id,
      parentId: this.parentId,
      unannounced: this.unannounced,
      cwd: this.cwd,
      additionalDirectories: this.additionalDirectories,
      title: this.title,
      updatedAt: this.updatedAt,
      seq: this.seq,
      truncated: this.truncated,
      usage: this.usage,
      messages: [...this.messages.values()],
      toolCalls: this.toolOrder.map(id => this.toolCalls.get(id)),
      plan: this.plan,
      plans: [...this.plans.values()],
      commands: this.commands,
      currentModeId: this.currentModeId,
      configOptions: this.configOptions,
      notices: this.notices,
      children: this.childrenSummary(),
      sessionMessages: [...this.sessionMessages.values()],
      unknown: this.unknown,
      droppedEvents: this.droppedEvents,
    }
  }

  childrenSummary() {
    return [...this.children.values()].map(child => trimJson(child, this.limits))
  }
}

/**
 * Create the transcript store used by one plugin instance.
 * @param {object} [options] - retention limits.
 * @returns {object} store API.
 */
export function createTranscriptStore(options = {}) {
  const limits = { ...DEFAULT_LIMITS, ...options }
  const sessions = new Map()
  const diagnostics = []

  const entry = sessionId => {
    const id = String(sessionId)
    let projection = sessions.get(id)
    if (!projection) {
      projection = new SessionProjection(id, limits)
      sessions.set(id, projection)
    }
    return projection
  }

  const diagnose = diagnostic => {
    diagnostics.push({ at: Date.now(), ...trimJson(diagnostic, limits) })
    if (diagnostics.length > 100) diagnostics.shift()
  }

  return {
    limits,
    /** Register a session the client itself created, loaded or resumed. */
    registerRoot(sessionId, info = {}) {
      const projection = entry(sessionId)
      projection.isRoot = true
      projection.unannounced = false
      projection.parentId = info.parentId ?? null
      if (info.cwd !== undefined) projection.cwd = info.cwd
      if (info.additionalDirectories !== undefined) projection.additionalDirectories = info.additionalDirectories
      return projection
    },
    /** Apply one `session/update` payload under its outer sessionId. */
    append(sessionId, update) {
      const id = String(sessionId)
      const created = !sessions.has(id)
      const projection = entry(id)
      const kind = projection.apply(update)
      // A child session may only arrive after its parent announced it with
      // subagent_update. Anything else is a protocol violation we record
      // instead of silently attributing the stream to the parent.
      if (created && projection.isRoot !== true && projection.parentId === null) {
        projection.unannounced = true
        diagnose({ kind: 'unannounced-child', sessionId: id, updateKind: kind })
      }
      if (update?.sessionUpdate === 'subagent_update' && update.sessionId !== undefined && update.sessionId !== null) {
        const childId = String(update.sessionId)
        const child = entry(childId)
        if (child.parentId === null) child.parentId = projection.id
        child.isRoot = false
        child.unannounced = false
        projection.children.set(childId, projection.children.get(childId) ?? { sessionId: childId })
      }
      return projection.record(kind, update, Date.now())
    },
    /** Read one session projection. */
    session(sessionId) {
      return sessions.get(String(sessionId))?.view() ?? null
    },
    /** Read a bounded event page for one session (or all when omitted). */
    events(sessionId, { since = 0, limit = 100, types } = {}) {
      const projection = sessions.get(String(sessionId))
      if (!projection) return { events: [], nextSeq: 0, truncated: false }
      let list = projection.events.filter(event => event.seq > since)
      if (Array.isArray(types) && types.length > 0) list = list.filter(event => types.includes(event.kind))
      const truncated = list.length > limit
      const page = list.slice(0, limit)
      return { events: page, nextSeq: page.length > 0 ? page[page.length - 1].seq : since, truncated }
    },
    /** All known sessions, children included. */
    all() {
      return [...sessions.values()].map(projection => projection.view())
    },
    /** Children of one session with their projected state. */
    children(parentSessionId) {
      const parent = sessions.get(String(parentSessionId))
      if (!parent) return []
      return [...parent.children.values()].map(child => {
        const projection = sessions.get(String(child.sessionId))
        return {
          ...trimJson(child, limits),
          seq: projection?.seq ?? 0,
          messages: projection ? [...projection.messages.values()] : [],
          toolCalls: projection ? projection.toolOrder.map(id => projection.toolCalls.get(id)) : [],
          plan: projection?.plan ?? [],
          usage: projection?.usage ?? null,
          notices: projection?.notices ?? [],
          sessionMessages: projection ? [...projection.sessionMessages.values()] : [],
        }
      })
    },
    /** Known protocol irregularities observed on the wire. */
    diagnostics() {
      return [...diagnostics]
    },
    /** Drop a session (session/delete or disconnect cleanup). */
    forget(sessionId) {
      sessions.delete(String(sessionId))
    },
    /** Mark a session as connection-terminated. */
    markDisconnected(sessionId, reason) {
      const projection = sessions.get(String(sessionId))
      if (!projection) return
      projection.record('disconnected', { reason }, Date.now())
    },
  }
}

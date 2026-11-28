/**
 * Dog records and the rules that read them: states, visibility, limits.
 *
 * A dog is one ACP agent process plus the bookkeeping that lets a later session
 * inherit it. Visibility is decided by the **owner session's** working
 * directory — the dog's own `cwd` is its execution directory and plays no part
 * in who may adopt it.
 * @module dsh-acpet/kennel/state
 */

/** The only states a dog can hold. */
export const DOG_STATE = Object.freeze({
  RUNNING: 'running',
  STOPPED: 'stopped',
  DEAD_SESSION: 'dead_session',
})

/** One dog as it is persisted and streamed. */
export function createDog({ name, target, cwd, ownerSessionId, ownerCwd, now = Date.now() }) {
  return {
    name,
    target,
    cwd,
    ownerSessionId,
    ownerCwd,
    state: DOG_STATE.STOPPED,
    acpSessionIds: [],
    createdAt: now,
    stoppedAt: now,
    lastProbe: null,
    restartable: null,
  }
}

/**
 * Mark a dog as running on a fresh process.
 * @param {object} dog - the record, mutated in place.
 * @param {string[]} acpSessionIds - sessions the process currently holds.
 */
export function markRunning(dog, acpSessionIds = []) {
  dog.state = DOG_STATE.RUNNING
  dog.stoppedAt = null
  if (acpSessionIds.length > 0) dog.acpSessionIds = [...acpSessionIds]
  return dog
}

/** Mark a dog as stopped: the process is gone, the record survives. */
export function markStopped(dog, now = Date.now()) {
  dog.state = DOG_STATE.STOPPED
  dog.stoppedAt = now
  return dog
}

/** Mark a dog whose ACP sessions no longer exist on the peer. */
export function markDeadSession(dog, now = Date.now()) {
  dog.state = DOG_STATE.DEAD_SESSION
  dog.stoppedAt = dog.stoppedAt ?? now
  dog.restartable = false
  return dog
}

/**
 * What a viewer may see of one dog.
 * @param {object} dog - record.
 * @param {{sessionId: string, cwd: string}} viewer - owner session and its cwd.
 * @returns {'own'|'adoptable'|null} visibility, or null when hidden.
 */
/**
 * Which viewer may see a dog: its owner, or the walker session the owner
 * designated for it (a walker is a child session, so it is never the owner).
 */
export function visibilityOf(dog, viewer, trusteeSessionId = null) {
  if (dog.ownerSessionId === viewer.sessionId) return 'own'
  if (trusteeSessionId !== null && trusteeSessionId === viewer.sessionId) return 'own'
  if (dog.ownerCwd !== viewer.cwd) return null
  return dog.state === DOG_STATE.RUNNING ? null : 'adoptable'
}

/**
 * Project the pack for one viewer.
 * @param {Iterable<object>} dogs - every record.
 * @param {{sessionId: string, cwd: string}} viewer - requesting session.
 * @returns {{own: object[], adoptable: object[]}} visible records.
 */
export function splitFor(dogs, viewer, trusteeOf = () => null) {
  const own = []
  const adoptable = []
  for (const dog of dogs) {
    const visibility = visibilityOf(dog, viewer, trusteeOf(dog.name))
    if (visibility === 'own') own.push(dog)
    else if (visibility === 'adoptable') adoptable.push(dog)
  }
  return { own, adoptable }
}

/** Counts shown on the board and in tool output. */
export function countsOf({ own, adoptable }) {
  return {
    own: own.length,
    running: own.filter(dog => dog.state === DOG_STATE.RUNNING).length,
    stopped: own.filter(dog => dog.state === DOG_STATE.STOPPED).length,
    dead: own.filter(dog => dog.state === DOG_STATE.DEAD_SESSION).length,
    adoptable: adoptable.length,
  }
}

/**
 * Whether one more running dog would exceed a limit.
 * @param {Iterable<object>} dogs - every record.
 * @param {{sessionId: string}} viewer - requesting session.
 * @param {{maxPerSession: number, maxGlobal: number}} limits - configured caps.
 * @returns {{ok: true} | {ok: false, reason: string, candidates: string[]}}
 */
export function checkCapacity(dogs, viewer, limits) {
  const running = [...dogs].filter(dog => dog.state === DOG_STATE.RUNNING)
  const userRunning = running.filter(dog => dog.ownerSessionId === viewer.sessionId)
  const candidates = userRunning.map(dog => dog.name)
  if (userRunning.length >= limits.maxPerSession) {
    return { ok: false, reason: 'session limit reached (' + limits.maxPerSession + ' running dogs)', candidates }
  }
  if (running.length >= limits.maxGlobal) {
    return { ok: false, reason: 'host limit reached (' + limits.maxGlobal + ' running dogs)', candidates }
  }
  return { ok: true }
}

/** A record as the board and tools render it (no internal handles). */
export function publicDog(dog, now = Date.now(), extra = {}) {
  return {
    name: dog.name,
    target: dog.target,
    state: dog.state,
    ownerSessionId: dog.ownerSessionId,
    cwd: dog.cwd,
    createdAt: dog.createdAt,
    stoppedAt: dog.stoppedAt,
    ageMs: now - dog.createdAt,
    restartable: dog.restartable,
    lastProbe: dog.lastProbe,
    acpSessionIds: [...(dog.acpSessionIds ?? [])],
    ...extra,
  }
}

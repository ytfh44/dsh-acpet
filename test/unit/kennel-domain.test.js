import { test } from 'node:test'
import assert from 'node:assert/strict'
import { composeName, isValidBase, stamp, toBase } from '../../host/kennel/names.js'
import {
  DOG_STATE, checkCapacity, countsOf, createDog, markDeadSession, markRunning, markStopped,
  publicDog, splitFor, visibilityOf,
} from '../../host/kennel/state.js'

const T0 = 1_700_000_000_000
const viewer = { sessionId: 'session-a', cwd: 'E:\\repo' }
const dogOf = overrides => ({ ...createDog({ name: 'alpha', target: 'omp', cwd: 'E:\\repo', ownerSessionId: 'session-a', ownerCwd: 'E:\\repo', now: T0 }), ...overrides })

test('names are base + base36 epoch seconds', () => {
  assert.equal(stamp(T0), Math.floor(T0 / 1000).toString(36))
  assert.equal(composeName('reviewer', () => false, T0), 'reviewer_' + stamp(T0))
})

test('a taken name falls back to a numeric tail without exceeding a second', () => {
  const taken = new Set(['reviewer_' + stamp(T0), 'reviewer_' + stamp(T0) + '-2'])
  assert.equal(composeName('reviewer', name => taken.has(name), T0), 'reviewer_' + stamp(T0) + '-3')
})

test('bases are lowercase kebab and free text normalizes into one', () => {
  assert.equal(isValidBase('reviewer'), true)
  assert.equal(isValidBase('Codex-2'), false, 'uppercase is not a base')
  assert.equal(isValidBase('-lead'), false)
  assert.equal(toBase('Open Code 2.4'), 'open-code-2-4')
  assert.equal(toBase('   '), 'dog')
  assert.throws(() => composeName('Bad Name', () => false, T0), /invalid dog base/)
})

test('a new dog starts stopped and keeps its owner workspace apart from its cwd', () => {
  const dog = createDog({ name: 'alpha_x', target: 'omp', cwd: 'E:\\other', ownerSessionId: 'session-a', ownerCwd: 'E:\\repo', now: T0 })
  assert.equal(dog.state, DOG_STATE.STOPPED)
  assert.equal(dog.cwd, 'E:\\other')
  assert.equal(dog.ownerCwd, 'E:\\repo')
  assert.deepEqual(dog.acpSessionIds, [])
})

test('state transitions are explicit and keep the record', () => {
  const dog = dogOf()
  markRunning(dog, ['s1', 's2'])
  assert.equal(dog.state, DOG_STATE.RUNNING)
  assert.deepEqual(dog.acpSessionIds, ['s1', 's2'])
  markStopped(dog, T0 + 1000)
  assert.equal(dog.state, DOG_STATE.STOPPED)
  assert.equal(dog.stoppedAt, T0 + 1000)
  markDeadSession(dog, T0 + 2000)
  assert.equal(dog.state, DOG_STATE.DEAD_SESSION)
  assert.equal(dog.restartable, false)
})

test('visibility: own dogs always, other sessions only when stopped in the same workspace', () => {
  assert.equal(visibilityOf(dogOf({ ownerSessionId: 'session-a', state: DOG_STATE.RUNNING }), viewer), 'own')
  assert.equal(visibilityOf(dogOf({ ownerSessionId: 'session-b', ownerCwd: 'E:\\repo', state: DOG_STATE.STOPPED }), viewer), 'adoptable')
  assert.equal(visibilityOf(dogOf({ ownerSessionId: 'session-b', ownerCwd: 'E:\\repo', state: DOG_STATE.RUNNING }), viewer), null)
  assert.equal(visibilityOf(dogOf({ ownerSessionId: 'session-b', ownerCwd: 'e:\\repo', state: DOG_STATE.STOPPED }), viewer), null, 'cwd comparison is exact')
  assert.equal(visibilityOf(dogOf({ ownerSessionId: 'session-b', ownerCwd: 'E:\\repo', cwd: 'E:\\elsewhere', state: DOG_STATE.STOPPED }), viewer), 'adoptable', 'the dog cwd does not affect visibility')
})

test('split and counts follow visibility', () => {
  const dogs = [
    dogOf({ name: 'own-1', ownerSessionId: 'session-a', state: DOG_STATE.RUNNING }),
    dogOf({ name: 'own-2', ownerSessionId: 'session-a', state: DOG_STATE.DEAD_SESSION }),
    dogOf({ name: 'other-1', ownerSessionId: 'session-b', state: DOG_STATE.STOPPED }),
    dogOf({ name: 'other-2', ownerSessionId: 'session-b', state: DOG_STATE.RUNNING }),
  ]
  const split = splitFor(dogs, viewer)
  assert.deepEqual(split.own.map(dog => dog.name), ['own-1', 'own-2'])
  assert.deepEqual(split.adoptable.map(dog => dog.name), ['other-1'])
  assert.deepEqual(countsOf(split), { own: 2, running: 1, stopped: 0, dead: 1, adoptable: 1 })
})

test('capacity is enforced per session first, then per host', () => {
  const dogs = [
    dogOf({ name: 'a', ownerSessionId: 'session-a', state: DOG_STATE.RUNNING }),
    dogOf({ name: 'b', ownerSessionId: 'session-b', state: DOG_STATE.RUNNING }),
  ]
  assert.deepEqual(checkCapacity(dogs, viewer, { maxPerSession: 2, maxGlobal: 4 }), { ok: true })
  const sessionFull = checkCapacity(dogs, viewer, { maxPerSession: 1, maxGlobal: 4 })
  assert.equal(sessionFull.ok, false)
  assert.match(sessionFull.reason, /session limit/)
  assert.deepEqual(sessionFull.candidates, ['a'])
  const hostFull = checkCapacity(dogs, viewer, { maxPerSession: 2, maxGlobal: 2 })
  assert.equal(hostFull.ok, false)
  assert.match(hostFull.reason, /host limit/)
})

test('the public projection never leaks process handles', () => {
  const dog = dogOf({ lastProbe: { at: T0, version: '19.2.1', quirks: 1 } })
  const view = publicDog(dog, T0 + 500)
  assert.deepEqual(Object.keys(view).sort(), [
    'acpSessionIds', 'ageMs', 'createdAt', 'cwd', 'lastProbe', 'name', 'ownerSessionId',
    'restartable', 'state', 'stoppedAt', 'target',
  ])
  assert.equal(view.ageMs, 500)
})

test('a designated walker session may see the dog it walks', () => {
  const dog = dogOf({ state: DOG_STATE.RUNNING })
  const walkerViewer = { sessionId: 'session-walker-x', cwd: 'E:\\repo' }
  assert.equal(visibilityOf(dog, walkerViewer), null, 'a walker is not the owner')
  assert.equal(visibilityOf(dog, walkerViewer, 'session-walker-x'), 'own')
  const split = splitFor([dog], walkerViewer, name => (name === 'alpha' ? 'session-walker-x' : null))
  assert.deepEqual(split.own.map(item => item.name), ['alpha'])
  assert.deepEqual(split.adoptable, [])
  assert.equal(splitFor([dog], walkerViewer).own.length, 0, 'without designation it stays invisible')
})

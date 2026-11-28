import { test } from 'node:test'
import assert from 'node:assert/strict'
import { WALKER_STATE, createWalkerRegistry, mintWalkerId } from '../../host/walker/registry.js'
import { WALKER_TOOLS } from '../../host/walker/prompt.js'

function services() {
  const activations = []
  const ctx = {
    on() {},
    get(name) {
      if (name === 'subagents') {
        return {
          async startActivation(spec) { activations.push(spec); return { childId: spec.childId } },
          async sendMessage() {},
        }
      }
      if (name === 'agents') return { get: () => undefined }
      return undefined
    },
  }
  return { ctx, activations }
}

function agent(id, { seams = true, cwd = 'E:\\repo' } = {}) {
  const sections = []
  let restrict = null
  const ctx = seams
    ? {
        systemPrompt: { section: value => { sections.push(value) } },
        tools: { restrict: value => { restrict = value } },
      }
    : {}
  return { id, session: { id, header: { cwd } }, ctx, sections, get restriction() { return restrict } }
}

const settings = () => ({ idleMinutes: 60, stallRounds: 5 })
const reg = (ctx) => createWalkerRegistry({ ctx, settings, mint: () => 'abc' })

test('status is enabled only when the services exist', () => {
  const disabled = reg({ get: () => undefined })
  assert.equal(disabled.status().enabled, false)
  assert.match(disabled.status().reason, /missing/)

  const { ctx } = services()
  assert.equal(reg(ctx).status().enabled, true)
})

test('spawn mints a recognisable child id and asks for a parent-delivered local child', async () => {
  const { ctx, activations } = services()
  const walkers = reg(ctx)
  const result = await walkers.spawn({
    parent: { id: 'session-root' },
    dog: { name: 'guide_x', target: 'omp', cwd: 'E:\\repo' },
    objective: '修好登录',
    scope: { paths: ['E:\\repo'], allowCommands: null },
    name: 'walker-a',
  })
  assert.equal(result.childId, mintWalkerId('abc'))
  assert.equal(result.childId.startsWith('session-walker-'), true)
  assert.equal(activations.length, 1)
  assert.equal(activations[0].provider, 'spawn')
  assert.equal(activations[0].delivery, 'parent')
  assert.equal(activations[0].parent.id, 'session-root')
  assert.equal(walkers.forDog('guide_x').state, WALKER_STATE.STARTING)
})

test('attach composes the three sections and the tool allowlist', async () => {
  const { ctx } = services()
  const walkers = reg(ctx)
  const spawned = await walkers.spawn({
    parent: { id: 'session-root' },
    dog: { name: 'guide_x', target: 'omp', cwd: 'E:\\repo' },
    objective: '修好登录',
    scope: { paths: ['E:\\repo'], allowCommands: null },
  })
  const child = agent(spawned.childId)
  const record = walkers.attach(child, { heelEnabled: true, teamEnabled: false })
  assert.equal(record.dog, 'guide_x')
  assert.deepEqual(child.sections.map(item => item.name), ['kennel:walker:rules', 'kennel:walker:binding', 'kennel:walker:done'])
  assert.ok(child.sections[0].order < -1000)
  assert.deepEqual(child.restriction, { allow: WALKER_TOOLS.filter(name => !name.startsWith('team_task_')) })
  assert.equal(walkers.forDog('guide_x').state, WALKER_STATE.WALKING)
})

test('nothing is composed while heel is off', () => {
  const { ctx } = services()
  const walkers = reg(ctx)
  const child = agent(mintWalkerId('zzz'))
  assert.equal(walkers.attach(child, { heelEnabled: false, teamEnabled: true }), null)
  assert.equal(child.sections.length, 0)
})

test('a team-forced child becomes a self-binding walker', () => {
  const { ctx } = services()
  const walkers = reg(ctx)
  const child = agent('session-ordinary-teammate')
  const record = walkers.attach(child, { heelEnabled: true, teamEnabled: true })
  assert.ok(record, 'forced conversion happens without a pending binding')
  assert.equal(record.forced, true)
  assert.equal(record.selfBind, true)
  assert.equal(record.dog, null)
  assert.match(child.sections[1].text, /未绑定/)
  assert.deepEqual(child.restriction, { allow: WALKER_TOOLS.filter(name => !name.startsWith('team_task_')) })
})

test('a child without the seams is refused and disables walker afterwards', async () => {
  const diagnostics = []
  const { ctx } = services()
  const walkers = createWalkerRegistry({ ctx, settings, mint: () => 'nope', onDiagnostic: item => diagnostics.push(item) })
  const spawned = await walkers.spawn({
    parent: { id: 'root' },
    dog: { name: 'guide_x', target: 'omp', cwd: 'E:\\repo' },
    objective: 'x',
    scope: { paths: [], allowCommands: null },
  })
  const broken = agent(spawned.childId, { seams: false })
  assert.equal(walkers.attach(broken, { heelEnabled: true, teamEnabled: false }), null)
  assert.equal(diagnostics.some(item => item.kind === 'walker-disabled'), true)
  assert.equal(walkers.status().enabled, false)
})

test('an explicit walk composes even while heel is off', async () => {
  const { ctx } = services()
  const walkers = reg(ctx)
  const spawned = await walkers.spawn({
    parent: { id: 'root' },
    dog: { name: 'guide_x', target: 'omp', cwd: 'E:\\repo' },
    objective: 'x',
    scope: { paths: [], allowCommands: null },
  })
  const child = agent(spawned.childId)
  const record = walkers.attach(child, { heelEnabled: false, teamEnabled: false })
  assert.ok(record)
  assert.equal(record.forced, false)
  assert.equal(child.sections.length, 3)
})

test('an unrelated child is left alone when heel is off', () => {
  const { ctx } = services()
  const walkers = reg(ctx)
  const child = agent('session-ordinary')
  assert.equal(walkers.attach(child, { heelEnabled: false, teamEnabled: true }), null)
})


test('release clears the dog binding', async () => {
  const { ctx } = services()
  const walkers = reg(ctx)
  const { childId } = await walkers.spawn({
    parent: { id: 'root' },
    dog: { name: 'guide_x', target: 'omp', cwd: 'E:\\repo' },
    objective: 'x',
    scope: { paths: [], allowCommands: null },
  })
  walkers.attach(agent(childId), { heelEnabled: true, teamEnabled: false })
  assert.equal(walkers.forDog('guide_x') !== null, true)
  walkers.release(childId)
  assert.equal(walkers.forDog('guide_x'), null)
  assert.deepEqual(walkers.list(), [])
})

test('an unusable service refuses to spawn instead of pretending', async () => {
  const walkers = reg({ get: () => undefined })
  await assert.rejects(
    walkers.spawn({ parent: { id: 'r' }, dog: { name: 'd', target: 'omp', cwd: '/' }, objective: 'x', scope: { paths: [], allowCommands: null } }),
    /missing/,
  )
})

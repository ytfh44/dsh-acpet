import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Config } from '../../index.js'
import { cfg, configuredTargets, isConfigRef } from '../../host/config.js'

const resolved = Config({})

/** Every field the settings page may edit without restarting the plugin. */
const VOLATILE = [
  ['targets'],
  ['defaultTarget'],
  ['promptWaitMs'],
  ['maxPromptWaitMs'],
  ['probe', 'defaultDepth'],
  ['probe', 'autoProbe'],
  ['probe', 'autoProbeDepth'],
  ['probe', 'hintOnError'],
]

/** Walk a schema path. */
function schemaAt(path) {
  return path.reduce((node, key) => node?.dict?.[key], Config)
}

test('every plugin config key keeps the defaults the old merge supplied', () => {
  assert.deepEqual(Object.keys(Config.dict), [
    'targets', 'defaultTarget', 'connectTimeoutMs', 'requestTimeoutMs', 'promptWaitMs', 'maxPromptWaitMs',
    'dataDir', 'probe', 'policy', 'limits', 'jobs',
  ])
  assert.equal(cfg(resolved, 'connectTimeoutMs'), 20000)
  assert.equal(cfg(resolved, 'requestTimeoutMs'), 60000)
  assert.equal(cfg(resolved, 'promptWaitMs'), 120000)
  assert.equal(cfg(resolved, 'maxPromptWaitMs'), 1800000)
  assert.equal(cfg(resolved, 'dataDir'), 'dsh-acpet-data')
  assert.equal(cfg(resolved, 'probe', 'defaultDepth'), 'shallow')
  assert.equal(cfg(resolved, 'probe', 'staleAfterMs'), 604800000)
  assert.equal(cfg(resolved, 'probe', 'deepTimeoutMs'), 90000)
  assert.equal(cfg(resolved, 'probe', 'autoProbe'), true)
  assert.equal(cfg(resolved, 'probe', 'autoProbeDepth'), 'shallow')
  assert.equal(cfg(resolved, 'probe', 'autoProbeDelayMs'), 4000)
  assert.equal(cfg(resolved, 'probe', 'hintOnError'), true)
  assert.equal(cfg(resolved, 'probe', 'cache'), true)
  assert.equal(cfg(resolved, 'policy', 'permissions'), 'allow_once')
  assert.equal(cfg(resolved, 'policy', 'elicit'), 'cancel')
  assert.equal(cfg(resolved, 'limits', 'maxEventsPerSession'), 4000)
  assert.equal(cfg(resolved, 'jobs', 'enabled'), true)
})

test('exactly the page-editable fields are volatile', () => {
  for (const path of VOLATILE) {
    assert.equal(schemaAt(path).meta.volatile, true, path.join('.'))
  }
  for (const key of ['connectTimeoutMs', 'requestTimeoutMs', 'dataDir', 'jobs']) {
    assert.notEqual(Config.dict[key].meta.volatile, true, key)
  }
  for (const key of ['staleAfterMs', 'deepTimeoutMs', 'autoProbeDelayMs', 'cache']) {
    assert.notEqual(Config.dict.probe.dict[key].meta.volatile, true, 'probe.' + key)
  }
})

test('volatile fields arrive as refs and cfg reads through them', () => {
  const withTargets = Config({ targets: [{ id: 'a', command: 'x' }], probe: { autoProbe: false } })
  assert.equal(isConfigRef(withTargets.targets), true)
  assert.equal(isConfigRef(withTargets.probe.autoProbe), true)
  assert.deepEqual(cfg(withTargets, 'targets'), [{ id: 'a', command: 'x', args: [], candidates: [], env: {} }])
  assert.equal(cfg(withTargets, 'probe', 'autoProbe'), false)
})

test('cfg reads plain values and missing paths without inventing them', () => {
  const plain = { a: { b: 1 }, c: 'x' }
  assert.equal(cfg(plain, 'c'), 'x')
  assert.equal(cfg(plain, 'a', 'b'), 1)
  assert.equal(cfg(plain, 'a', 'zzz'), undefined)
  assert.equal(cfg(undefined, 'a'), undefined)
})

test('targets fall back to the host defaults when the list is empty', () => {
  const ids = configuredTargets({}).map(target => target.id)
  assert.deepEqual(ids, ['omp', 'opencode'])
  const configured = configuredTargets(Config({ targets: [{ id: 'only', command: 'only' }] }))
  assert.deepEqual(configured.map(target => target.id), ['only'])
})

test('target normalization drops unusable and duplicate entries', () => {
  // Raw config values reach normalization before validation only through the
  // composition layer; the helper itself must stay defensive about them.
  const targets = configuredTargets({
    targets: [
      { id: 'good', command: 'cmd', title: 'Good', args: ['--acp'], candidates: ['/x'], env: { A: '1', B: 2 } },
      { id: '', command: 'no-id' },
      { id: 'no-command', command: '   ' },
      { id: 'good', command: 'duplicate' },
      { id: 'bad-env', command: 'cmd', env: ['not', 'an', 'object'] },
    ],
  })
  assert.deepEqual(targets.map(target => target.id), ['good', 'bad-env'])
  assert.equal(targets[0].title, 'Good')
  assert.deepEqual(targets[0].args, ['--acp'])
  assert.deepEqual(targets[0].env, { A: '1' })
  assert.equal(targets[1].title, 'bad-env')
  assert.deepEqual(targets[1].env, {})
})

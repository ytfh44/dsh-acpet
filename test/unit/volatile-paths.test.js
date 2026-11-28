import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedKeys, isPathChanged } from '../../host/config.js'

test('an empty path list means every value may have changed', () => {
  assert.equal(changedKeys(undefined), null)
  assert.equal(changedKeys([]), null)
  assert.equal(changedKeys([[]]), null)
})

test('changed keys are the first path segment', () => {
  assert.deepEqual([...changedKeys([['targets'], ['probe', 'autoProbe']])], ['targets', 'probe'])
})

test('a path matches itself and its descendants only', () => {
  assert.equal(isPathChanged([], 'targets'), true)
  assert.equal(isPathChanged([['targets']], 'targets'), true)
  assert.equal(isPathChanged([['probe', 'autoProbe']], 'probe', 'autoProbe'), true)
  assert.equal(isPathChanged([['probe']], 'probe', 'autoProbe'), true)
  assert.equal(isPathChanged([['probe', 'autoProbe', 'deep']], 'probe', 'autoProbe'), true)
  assert.equal(isPathChanged([['probe', 'autoProbeDepth']], 'probe', 'autoProbe'), false)
  assert.equal(isPathChanged([['targets']], 'defaultTarget'), false)
  assert.equal(isPathChanged([['probe']], 'targets'), false)
})

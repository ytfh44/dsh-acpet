import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { decidePermission, isWithinRoots, rootSetOf, windowLines, canonicalPath } from '../../host/policy.js'

test('root containment rejects siblings that share a prefix', () => {
  const work = resolve('work-under-test')
  assert.equal(isWithinRoots([work], resolve(work, 'file.txt')), true)
  assert.equal(isWithinRoots([work], work + '-other'), false)
})

test('root sets include working directory and additional directories', () => {
  const work = resolve('work-under-test')
  const extra = resolve('extra-under-test')
  const set = rootSetOf({ cwd: work, additionalDirectories: [extra] })
  assert.equal(set.cwd, work)
  assert.equal(set.roots.length, 2)
  assert.equal(rootSetOf({}).roots.length, 0)
})

test('permission decisions follow the configured mode', () => {
  const options = [
    { optionId: 'a1', kind: 'allow_once' },
    { optionId: 'aa', kind: 'allow_always' },
    { optionId: 'r1', kind: 'reject_once' },
  ]
  assert.deepEqual(decidePermission(options, 'allow_once'), { kind: 'selected', optionId: 'a1' })
  assert.deepEqual(decidePermission(options, 'allow_always'), { kind: 'selected', optionId: 'aa' })
  assert.deepEqual(decidePermission(options, 'deny'), { kind: 'selected', optionId: 'r1' })
  assert.deepEqual(decidePermission(options, 'ask'), { kind: 'ask', optionId: null })
  assert.deepEqual(decidePermission([{ optionId: 'r', kind: 'reject_once' }], 'allow_once'), { kind: 'cancelled', optionId: null })
})

test('line windows are 1-based and bounded', () => {
  const text = 'a\nb\nc\nd'
  assert.equal(windowLines(text, 2, 2), 'b\nc')
  assert.equal(windowLines(text, undefined, 2), 'a\nb')
  assert.equal(windowLines(text, undefined, undefined), text)
})

test('canonicalPath resolves relative input to an absolute form', () => {
  const resolved = canonicalPath('relative-file')
  assert.equal(resolved, canonicalPath(resolve('relative-file')))
  assert.equal(resolved.includes('relative-file'), true)
})

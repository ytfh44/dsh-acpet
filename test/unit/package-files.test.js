import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
const files = Array.isArray(pkg.files) ? pkg.files : []

/** Turn a `files` entry into the regex npm's include list effectively applies. */
function patternToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/gu, '[^/]*')
  return new RegExp('^' + escaped + '$', 'u')
}

const matchers = files.map(pattern => ({ pattern, regex: patternToRegExp(pattern) }))

/** Whether the published tarball would contain this repo-relative path. */
function shipped(path) {
  return matchers.some(entry => entry.regex.test(path))
}

/** Every runtime module that must be present in the tarball. */
function runtimeFiles() {
  const found = ['index.js', 'kennel.js', 'client.js', 'cordis.patch.yml']
  const walk = dir => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = dir + '/' + name
      const stat = statSync(join(ROOT, rel))
      if (stat.isDirectory()) walk(rel)
      else if (name.endsWith('.js')) found.push(rel)
    }
  }
  walk('host')
  for (const name of readdirSync(join(ROOT, 'locale'))) {
    if (name.endsWith('.json')) found.push('locale/' + name)
  }
  return found
}

test('every runtime module is covered by the package files list', () => {
  const uncovered = runtimeFiles().filter(path => !shipped(path))
  assert.deepEqual(uncovered, [], 'these modules would be missing from the published tarball')
})

test('the walker modules are explicitly shipped', () => {
  for (const path of ['host/walker/prompt.js', 'host/walker/registry.js', 'host/walker/scope.js', 'host/walker/watch.js', 'host/walker/evidence.js', 'host/walker/selfcheck.js']) {
    assert.equal(shipped(path), true, path + ' must be listed in package.json files')
  }
})

test('the shipped list does not swallow private or generated trees', () => {
  const forbidden = ['node_modules', '.git', 'reports', 'test', 'dsh-acpet-data', '.dsh-project-memory']
  for (const dir of forbidden) {
    assert.equal(shipped(dir + '/anything.js'), false, dir + ' must never ship')
  }
  assert.deepEqual(files.filter(item => typeof item !== 'string'), [])
})

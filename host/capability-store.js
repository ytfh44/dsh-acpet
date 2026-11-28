/**
 * Persisted capability cache. Findings are keyed by target id plus the
 * fingerprint of the exact binary/build they describe, so a version bump can
 * never inherit another build's conclusions. A corrupt or unreadable cache is
 * dropped, never trusted.
 * @module dsh-acpet/capability-store
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * @param {object} options - cache location and freshness policy.
 * @param {string} options.dir - directory holding `capabilities.json`.
 * @param {number} [options.staleAfterMs] - age after which a cached entry is ignored.
 * @param {number} [options.maxEntries] - bound on retained entries.
 * @param {() => number} [options.now] - test clock.
 */
export function createCapabilityStore({ dir, staleAfterMs = 604800000, maxEntries = 64, now = () => Date.now() }) {
  const file = join(dir, 'capabilities.json')
  let loaded = null
  const diagnostics = []

  const diagnose = message => {
    diagnostics.push({ at: now(), message })
    if (diagnostics.length > 50) diagnostics.shift()
  }

  async function load(force = false) {
    if (loaded && !force) return loaded
    try {
      const text = await readFile(file, 'utf8')
      const parsed = JSON.parse(text)
      if (parsed?.version !== 1 || !Array.isArray(parsed.entries)) throw new Error('unsupported cache shape')
      const entries = parsed.entries.filter(entry => entry && typeof entry.key === 'string' && typeof entry.targetId === 'string')
      loaded = { version: 1, entries }
    } catch (error) {
      if (error?.code !== 'ENOENT') diagnose('capability cache ignored: ' + (error instanceof Error ? error.message : String(error)))
      loaded = { version: 1, entries: [] }
    }
    return loaded
  }

  const keyOf = (targetId, fingerprint) => targetId + '::' + fingerprint

  return {
    dir,
    file,
    diagnostics() { return [...diagnostics] },
    /**
     * Read one target's cached findings.
     * @param {string} targetId - configured target id.
     * @param {string} fingerprint - build fingerprint.
     * @returns {Promise<{entry: object|null, stale: boolean}>}
     */
    async get(targetId, fingerprint) {
      const cache = await load()
      const entry = cache.entries.find(item => item.key === keyOf(targetId, fingerprint))
      if (!entry) return { entry: null, stale: false }
      const age = now() - (entry.at ?? 0)
      if (age > staleAfterMs) return { entry, stale: true }
      return { entry, stale: false }
    },
    /**
     * Persist one capability state.
     * @param {string} targetId - configured target id.
     * @param {object} state - capability state carrying `fingerprint`.
     */
    async put(targetId, state) {
      if (!state?.fingerprint) throw new Error('capability state has no fingerprint')
      const cache = await load()
      const key = keyOf(targetId, state.fingerprint)
      const entry = { key, targetId, fingerprint: state.fingerprint, at: now(), state: { ...state, createdAt: state.createdAt ?? now() } }
      cache.entries = cache.entries.filter(item => item.key !== key)
      cache.entries.unshift(entry)
      if (cache.entries.length > maxEntries) cache.entries = cache.entries.slice(0, maxEntries)
      await mkdir(dirname(file), { recursive: true })
      const temporary = file + '.tmp'
      await writeFile(temporary, JSON.stringify({ version: 1, entries: cache.entries }, null, 2), 'utf8')
      await rename(temporary, file)
      return entry
    },
    /** List cached entries with their age. */
    async list() {
      const cache = await load()
      return cache.entries.map(entry => ({ targetId: entry.targetId, fingerprint: entry.fingerprint, at: entry.at, ageMs: now() - entry.at, stale: now() - entry.at > staleAfterMs }))
    },
  }
}

/**
 * Kennel persistence: one JSON document per profile.
 *
 * `$DSH_HOME` is shared by every profile under the same home, so the file name
 * carries the profile. A corrupt document is moved aside rather than dropped:
 * the records are recoverable by hand, and the board says what happened.
 * @module dsh-acpet/kennel/store
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

/** Current on-disk shape. */
const FORMAT = 1

/**
 * Resolve the file a profile's pack lives in.
 * @param {string} dataDir - absolute directory.
 * @param {string} profile - profile name.
 * @returns {string} absolute file path.
 */
export function kennelFile(dataDir, profile) {
  return join(dataDir, 'kennel.' + profile + '.json')
}

/**
 * @param {object} options - location and side channels.
 * @param {string} options.file - absolute path.
 * @param {(diagnostic: object) => void} [options.onDiagnostic] - corruption and write failures.
 * @param {() => number} [options.now] - test clock.
 */
export function createKennelStore({ file, onDiagnostic, now = () => Date.now() }) {
  let loaded = null

  /** Read the document; a missing file is an empty pack, not an error. */
  async function load() {
    if (loaded !== null) return loaded
    try {
      const text = await readFile(file, 'utf8')
      const parsed = JSON.parse(text)
      if (parsed?.version !== FORMAT || !Array.isArray(parsed.dogs)) throw new Error('unsupported kennel document')
      loaded = {
        version: FORMAT,
        seq: Number(parsed.seq) || 0,
        dogs: parsed.dogs.filter(isRecord),
        heel: isPlainRecord(parsed.heel) ? parsed.heel : {},
      }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        loaded = { version: FORMAT, seq: 0, dogs: [], heel: {} }
        return loaded
      }
      const backup = file + '.corrupt-' + now()
      try {
        await rename(file, backup)
        onDiagnostic?.({ kind: 'kennel-store-corrupt', file, backup, error: String(error?.message ?? error) })
      } catch (renameError) {
        onDiagnostic?.({ kind: 'kennel-store-unreadable', file, error: String(error?.message ?? error), renameError: String(renameError?.message ?? renameError) })
      }
      loaded = { version: FORMAT, seq: 0, dogs: [], heel: {} }
    }
    return loaded
  }

  return {
    file,
    load,
    /** Replace the persisted pack and bump the sequence. */
    async save(dogs, seq, heel = {}) {
      const document = { version: FORMAT, seq, dogs, heel }
      await mkdir(dirname(file), { recursive: true })
      const temporary = file + '.tmp'
      await writeFile(temporary, JSON.stringify(document, null, 2), 'utf8')
      await rename(temporary, file)
      loaded = document
    },
    /** Forget the in-memory copy (tests and profile switches). */
    reset() {
      loaded = null
    },
  }
}

/** Keep only records this version understands. */
function isRecord(dog) {
  return Boolean(dog)
    && typeof dog.name === 'string'
    && typeof dog.target === 'string'
    && typeof dog.cwd === 'string'
    && typeof dog.ownerSessionId === 'string'
    && typeof dog.ownerCwd === 'string'
    && (dog.state === 'running' || dog.state === 'stopped' || dog.state === 'dead_session')
}

/** A plain object of booleans keyed by session id. */
function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every(item => typeof item === 'boolean')
}

/**
 * The directory the pack lives in, resolved the way the rest of the plugin
 * does: an absolute `dataDir` wins, otherwise it is relative to `$DSH_HOME`.
 * @param {string|undefined} dataDir - configured directory.
 * @returns {string} absolute directory.
 */
export function resolveDataDir(dataDir) {
  const value = typeof dataDir === 'string' && dataDir.length > 0 ? dataDir : 'dsh-acpet-data'
  if (value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value)) return value
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim().length > 0
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  return join(home, value)
}

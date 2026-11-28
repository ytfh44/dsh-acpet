/**
 * Configuration reads for one Loader entry.
 *
 * Fields declared `.volatile()` in the plugin's Config arrive as refs that
 * update in place when the settings page saves; ordinary fields arrive as
 * plain values. Reading through one helper keeps "is this field live?" from
 * becoming implicit knowledge, and lets a field become editable without
 * changing every read site's shape.
 * @module dsh-acpet/config
 */

import { normalizeTargets, defaultTargets } from './targets.js'

/**
 * True when the value is a volatile config reference rather than a plain value.
 * A ref owns `get` and not `set`; a plain object may legitimately own both.
 * @param {unknown} value - candidate config value.
 * @returns {boolean}
 */
export function isConfigRef(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.get === 'function' && typeof value.set !== 'function'
}

/**
 * Read one config path, dereferencing a volatile ref at the addressed value.
 * @param {object|undefined} config - plugin config (volatile fields are refs).
 * @param {...string} path - field path, outermost first.
 * @returns {*} the current value, or undefined when the path is absent.
 */
export function cfg(config, ...path) {
  let node = config
  for (const key of path) {
    if (node === null || node === undefined) return undefined
    node = node[key]
    if (isConfigRef(node)) node = node.get()
  }
  return node
}

/**
 * Top-level fields touched by one `loader/volatile-update` path list.
 *
 * An empty path list means every config value may have changed, which is
 * reported as `null` — a set with no keys would read as the opposite claim.
 * @param {readonly (readonly string[])[]|undefined} paths - changed paths.
 * @returns {Set<string>|null} top-level field names; `null` means "all".
 */
export function changedKeys(paths) {
  if (!Array.isArray(paths) || paths.length === 0) return null
  const keys = new Set()
  for (const path of paths) {
    if (!Array.isArray(path) || path.length === 0) return null
    keys.add(path[0])
  }
  return keys
}

/**
 * Whether a volatile-update path list touches one config path.
 *
 * Both directions count: a listed ancestor (the whole object was replaced)
 * and a listed descendant (one nested leaf changed) both make the addressed
 * field's current value uncertain.
 * @param {readonly (readonly string[])[]|undefined} paths - changed paths.
 * @param {...string} path - config path to test.
 * @returns {boolean} true when missing evidence must be read as "changed".
 */
export function isPathChanged(paths, ...path) {
  if (!Array.isArray(paths) || paths.length === 0) return true
  const prefixOf = (short, long) => short.length <= long.length && short.every((key, index) => long[index] === key)
  return paths.some(candidate => Array.isArray(candidate) && (prefixOf(candidate, path) || prefixOf(path, candidate)))
}

/**
 * The targets this entry exposes: configured ones, else this host's defaults.
 * The empty case stays a runtime fallback so the UI can clear the list without
 * silently disabling the plugin.
 * @param {object|undefined} config - plugin config.
 * @returns {object[]} normalized targets.
 */
export function configuredTargets(config) {
  const normalized = normalizeTargets(cfg(config, 'targets'))
  return normalized.length > 0 ? normalized : normalizeTargets(defaultTargets())
}

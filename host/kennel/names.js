/**
 * Dog names: `<base>_<timestamp>` where the timestamp is the epoch second in
 * base36. The suffix exists to make a re-named dog unique without a counter
 * that would collide across sessions; a collision inside one second falls back
 * to a numeric tail.
 * @module dsh-acpet/kennel/names
 */

/** The base part of a name: lowercase kebab, no leading separator. */
const BASE_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/**
 * Whether a caller-supplied base is usable.
 * @param {unknown} value - candidate base.
 * @returns {boolean}
 */
export function isValidBase(value) {
  return typeof value === 'string' && BASE_PATTERN.test(value)
}

/**
 * The suffix for one instant, in base36 seconds.
 * @param {number} [now] - epoch milliseconds.
 * @returns {string} the suffix without its leading underscore.
 */
export function stamp(now = Date.now()) {
  return Math.floor(now / 1000).toString(36)
}

/**
 * Compose a unique name from a base, appending `-2`, `-3` when the first
 * candidate is taken.
 * @param {string} base - validated base.
 * @param {(name: string) => boolean} taken - whether a name is already in use.
 * @param {number} [now] - epoch milliseconds.
 * @returns {string} the name to use.
 */
export function composeName(base, taken, now = Date.now()) {
  if (!isValidBase(base)) throw new Error('invalid dog base name: ' + String(base))
  const first = base + '_' + stamp(now)
  if (!taken(first)) return first
  for (let index = 2; index < 1000; index += 1) {
    const candidate = first + '-' + index
    if (!taken(candidate)) return candidate
  }
  throw new Error('no free name for base ' + base)
}

/**
 * Normalize free text into a base: lowercase, non-kebab runs collapsed to `-`.
 * @param {string} value - raw text (for example a target id).
 * @returns {string} a valid base.
 */
export function toBase(value) {
  const cleaned = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return cleaned || 'dog'
}

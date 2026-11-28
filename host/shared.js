/**
 * The one channel the two rows share.
 *
 * The tool row and the Kennel row are sibling Loader entries. A value provided
 * on one sibling's context is not visible from the other's `ctx.get`, and the
 * Loader gives each row its own module graph, so a module-level variable is not
 * shared either. The process-wide symbol registry below is the only place both
 * halves reliably meet. It stays soft: either side may be absent, and each side
 * checks before using the other.
 * @module dsh-acpet/shared
 */

const KEY = Symbol.for('dsh-acpet.shared-slots')

/** @type {Map<string, unknown>} */
const slots = globalThis[KEY] ?? (globalThis[KEY] = new Map())

/**
 * Publish one value under a name.
 * @param {string} name - slot name.
 * @param {unknown} value - the value to publish.
 * @returns {() => void} disposer that clears the slot only if it still holds this value.
 */
export function setShared(name, value) {
  slots.set(name, value)
  return () => {
    if (slots.get(name) === value) slots.delete(name)
  }
}

/**
 * Read a published value.
 * @param {string} name - slot name.
 * @returns {unknown} the value, or null when nobody published it.
 */
export function getShared(name) {
  return slots.get(name) ?? null
}

/**
 * Output/input shape helpers for the host's restricted JSON-Schema subset.
 * The host supports: type, oneOf, properties, required, additionalProperties,
 * items, enum, const (plus annotations). It rejects anyOf, type arrays and
 * nullable; a nullable value is oneOf [{type:T},{type:'null'}].
 *
 * Raw-registered tools own their own argument validation, so every tool in this
 * plugin routes input through validateArgs and every result through make, which
 * projects a value onto its declared shape. Schema drift is then impossible by
 * construction.
 * @module dsh-acpet/schema
 */

/** Argument failure carrying the code the host reports as a tool error. */
export class InputError extends Error {
  /**
   * @param {string} message - what is wrong with the arguments.
   * @param {string} [code] - machine-readable code.
   */
  constructor(message, code = 'INVALID_ARGUMENT') {
    super(message)
    this.name = 'InputError'
    this.code = code
  }
}

/** Node constructors for the supported subset. */
export const S = {
  string: () => ({ type: 'string' }),
  number: () => ({ type: 'number' }),
  integer: () => ({ type: 'integer' }),
  boolean: () => ({ type: 'boolean' }),
  null: () => ({ type: 'null' }),
  array: items => ({ type: 'array', items }),
  object: properties => ({ type: 'object', properties, additionalProperties: false }),
  openObject: () => ({ type: 'object', additionalProperties: true }),
  enum: values => ({ type: 'string', enum: values }),
  nullable: node => ({ oneOf: [node, { type: 'null' }] }),
}

/** True when a schema node accepts null through a oneOf branch. */
export function isNullable(node) {
  return Array.isArray(node?.oneOf) && node.oneOf.some(branch => branch?.type === 'null')
}

/**
 * Build a model-facing output declaration from a single shape descriptor.
 * @param {Record<string, object>} shape - declared property nodes.
 * @param {(args: unknown, value: unknown) => object} [presentationMeta] - replayable card data.
 * @returns {{schema: object, render: Function, presentationMeta?: Function}}
 */
export function output(shape, presentationMeta) {
  return {
    schema: { type: 'object', properties: shape, additionalProperties: false },
    render: (_args, value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }],
    ...(presentationMeta ? { presentationMeta } : {}),
  }
}

/**
 * Project a value onto the declared shape: nulls survive only for nullable
 * fields and undeclared keys are dropped.
 * @param {Record<string, object>} shape - declared property nodes.
 * @param {Record<string, unknown>} [value] - candidate value.
 * @returns {Record<string, unknown>}
 */
export function make(shape, value = {}) {
  const out = {}
  for (const key of Object.keys(shape)) {
    if (!Object.hasOwn(value, key)) continue
    const item = value[key]
    if (item === undefined) continue
    if (item === null) {
      if (isNullable(shape[key])) out[key] = null
      continue
    }
    out[key] = item
  }
  return out
}

const CUSTOM_KEYS = new Set(['min', 'max', 'maxLength', 'minLength', 'maxItems', 'maxKeys', 'allowEmpty', 'format'])

/**
 * Model-facing parameter schema: the same shape with custom limits stripped.
 * @param {Record<string, object>} shape - declared property nodes.
 * @param {string[]} [required] - required property names.
 * @returns {object}
 */
export function parameters(shape, required = []) {
  const clean = node => {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(clean)
    const out = {}
    for (const [key, value] of Object.entries(node)) {
      if (CUSTOM_KEYS.has(key)) continue
      if (key === 'additionalProperties' && value && typeof value === 'object') out[key] = true
      else out[key] = clean(value)
    }
    return out
  }
  const projected = clean({ type: 'object', properties: shape, additionalProperties: false })
  return required.length ? { ...projected, required } : projected
}

/**
 * Validate arguments against the raw subset schema plus custom limits.
 * @param {object} shape - schema node with possible custom keys.
 * @param {unknown} args - candidate arguments.
 * @param {string} [path] - diagnostic path prefix.
 */
export function validateArgs(shape, args, path = 'args') {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    throw new InputError(path + ' must be an object')
  }
  if (shape.type === 'object' || shape.properties) {
    for (const key of shape.required ?? []) {
      if (!Object.hasOwn(args, key) || args[key] === undefined) throw new InputError(path + '.' + key + ' is required')
    }
    for (const [key, item] of Object.entries(args)) {
      if (item === undefined) continue
      const node = shape.properties?.[key]
      if (!node) {
        if (shape.additionalProperties === true) continue
        throw new InputError(path + '.' + key + ' is not a declared parameter')
      }
      validateNode(node, item, path + '.' + key)
    }
    return
  }
  validateNode(shape, args, path)
}

function validateNode(node, value, path) {
  if (value === null) {
    if (isNullable(node)) return
    throw new InputError(path + ' may not be null')
  }
  if (Array.isArray(node?.oneOf)) {
    const matched = node.oneOf.filter(branch => { try { validateNode({ ...branch }, value, path); return true } catch { return false } })
    if (matched.length !== 1) throw new InputError(path + ' does not match exactly one allowed shape')
    return
  }
  const type = node?.type
  if (type === 'string') {
    if (typeof value !== 'string') throw new InputError(path + ' must be a string')
    if (node.maxLength !== undefined && value.length > node.maxLength) throw new InputError(path + ' is longer than ' + node.maxLength)
    if (node.minLength !== undefined && value.length < node.minLength) throw new InputError(path + ' is shorter than ' + node.minLength)
    if (node.allowEmpty === false && value.length === 0) throw new InputError(path + ' may not be empty')
    if (Array.isArray(node.enum) && !node.enum.includes(value)) throw new InputError(path + ' must be one of: ' + node.enum.join(', '))
    return
  }
  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || (type === 'integer' && !Number.isInteger(value))) throw new InputError(path + ' must be a ' + type)
    if (node.min !== undefined && value < node.min) throw new InputError(path + ' must be >= ' + node.min)
    if (node.max !== undefined && value > node.max) throw new InputError(path + ' must be <= ' + node.max)
    return
  }
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw new InputError(path + ' must be a boolean')
    return
  }
  if (type === 'null') throw new InputError(path + ' may not be null')
  if (type === 'array') {
    if (!Array.isArray(value)) throw new InputError(path + ' must be an array')
    if (node.maxItems !== undefined && value.length > node.maxItems) throw new InputError(path + ' has more than ' + node.maxItems + ' items')
    for (let index = 0; index < value.length; index += 1) validateNode(node.items ?? {}, value[index], path + '[' + index + ']')
    return
  }
  if (type === 'object') {
    if (typeof value !== 'object' || Array.isArray(value)) throw new InputError(path + ' must be an object')
    if (hasProperties(node)) {
      for (const key of node.required ?? []) if (!Object.hasOwn(value, key)) throw new InputError(path + '.' + key + ' is required')
      for (const [key, item] of Object.entries(value)) {
        const child = node.properties?.[key]
        if (!child) {
          if (node.additionalProperties === true) continue
          throw new InputError(path + '.' + key + ' is not a declared parameter')
        }
        validateNode(child, item, path + '.' + key)
      }
      if (node.maxKeys !== undefined && Object.keys(value).length > node.maxKeys) throw new InputError(path + ' has more than ' + node.maxKeys + ' keys')
    } else if (node.additionalProperties && typeof node.additionalProperties === 'object') {
      for (const [key, item] of Object.entries(value)) validateNode(node.additionalProperties, item, path + '.' + key)
      if (node.maxKeys !== undefined && Object.keys(value).length > node.maxKeys) throw new InputError(path + ' has more than ' + node.maxKeys + ' keys')
    } else if (node.additionalProperties === false) {
      throw new InputError(path + ' may not contain properties')
    }
  }
}

function hasProperties(node) {
  return Boolean(node?.properties) || (Array.isArray(node?.required) && node.required.length > 0)
}

/**
 * Test-only: collect shape violations of a built output value.
 * @param {Record<string, object>} shape - declared property nodes.
 * @param {unknown} value - produced value.
 * @param {string} [path] - diagnostic path prefix.
 * @returns {string[]}
 */
export function checkOutput(shape, value, path = 'value') {
  const errors = []
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    errors.push(path + ' must be an object')
    return errors
  }
  for (const [key, node] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) continue
    if (value[key] === null) {
      if (!isNullable(node)) errors.push(path + '.' + key + ' may not be null')
      continue
    }
    try { validateNode(node, value[key], path + '.' + key) } catch (error) { errors.push(String(error.message)) }
  }
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(shape, key)) errors.push(path + '.' + key + ' is not declared')
  }
  return errors
}

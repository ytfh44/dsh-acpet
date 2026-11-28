import { test } from 'node:test'
import assert from 'node:assert/strict'

/**
 * Load the Client bundle once. It registers its factory on a `window` shim, and
 * ESM caches the module, so every test reuses the same registration.
 */
async function loadSpec() {
  if (!globalThis.window?.__ModuleLoader__?.__spec) {
    const spec = { value: null }
    globalThis.window = { __ModuleLoader__: { load(value) { spec.value = value } } }
    await import('../../client.js')
    globalThis.window.__ModuleLoader__.__spec = spec.value
  }
  return globalThis.window.__ModuleLoader__.__spec
}

/** Minimal React surface: components are invoked directly so a tree comes out. */
function fakeReact() {
  const React = {
    Fragment: 'fragment',
    createElement(type, props, ...children) {
      // React hands children to a component through `props.children`; a fake
      // that drops them silently loses whole subtrees (and every input).
      const bag = { ...(props ?? {}) }
      if (children.length === 1) bag.children = children[0]
      else if (children.length > 1) bag.children = children
      return typeof type === 'function' ? type(bag) : { type, props: bag, children }
    },
    useCallback: fn => fn,
    useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useEffect: () => {},
    useRef: initial => ({ current: initial }),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  }
  return React
}

/** Collect every host element of one tag. */
function collect(node, tag, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const item of node) collect(item, tag, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (node.type === tag) out.push(node)
  for (const child of node.children ?? []) collect(child, tag, out)
  return out
}

/** Collect elements by a predicate over their props. */
function where(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node === 'boolean') return out
  if (Array.isArray(node)) {
    for (const item of node) where(item, predicate, out)
    return out
  }
  if (typeof node !== 'object') return out
  if (predicate(node)) out.push(node)
  for (const child of node.children ?? []) where(child, predicate, out)
  return out
}

/** Every text node, flattened. */
function textOf(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node !== 'object') return String(node)
  return (node.children ?? []).map(textOf).join('')
}

function snapshot(overrides = {}) {
  return {
    status: 'ready',
    value: {
      targets: [
        { id: 'omp', title: 'oh-my-pi', command: 'omp', args: ['--acp', '--verbose flag'], candidates: ['C:/bin/omp.exe'], env: {} },
      ],
      defaultTarget: 'omp',
      promptWaitMs: 120000,
      maxPromptWaitMs: 1800000,
      probe: { autoProbe: true, autoProbeDepth: 'shallow', defaultDepth: 'shallow', hintOnError: true },
    },
    base: {},
    user: {},
    revision: 4,
    writable: true,
    ...overrides,
  }
}

async function renderPage(props) {
  const spec = await loadSpec()
  const plugin = spec.factory(name => {
    if (name === 'react') return fakeReact()
    throw new Error('the client bundle requires an unexpected module: ' + name)
  })
  const registrations = []
  plugin.apply({
    effect: run => { run(); return () => {} },
    locale: { register: () => () => {}, bind: () => key => '«' + key + '»' },
    configForms: { get: () => null, whileServed: (_namespaces, register) => register(new Set()) },
    get: () => undefined,
    slots: {
      inject: (_name, register) => register(),
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
    },
  })
  const entry = registrations.find(item => item.options.name === 'plugins.row.config' && item.options.key === 'dsh-acpet#dsh-acpet')
  assert.ok(entry, 'the tool row must register its configuration page')
  return entry.component(props)
}

/** Mount the client half and record every slot registration it makes. */
async function mountClient(extras = {}) {
  const spec = await loadSpec()
  const plugin = spec.factory(name => {
    if (name === 'react') return fakeReact()
    throw new Error('the client bundle requires an unexpected module: ' + name)
  })
  const registrations = []
  const tabs = []
  plugin.apply({
    effect: run => { run(); return () => {} },
    locale: { register: () => () => {}, bind: () => key => '«' + key + '»' },
    configForms: { get: () => null, whileServed: (_namespaces, register) => register(new Set()) },
    get: name => (name === 'sidebarRightTabs' ? { register: spec => { tabs.push(spec); return () => {} } } : extras.get?.(name)),
    slots: {
      inject: (_name, register) => register(),
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
    },
  })
  return { registrations, tabs }
}

test('the kennel board registers its tab, body and title', async () => {
  const { registrations, tabs } = await mountClient()
  assert.deepEqual(tabs.map(tab => tab.id), ['dsh-acpet-kennel'])
  const names = registrations.map(item => item.options.name)
  assert.deepEqual([...new Set(names)].sort(), [
    'conversation.input.model.options',
    'plugins.row.config',
    'sidebar.right.pane.tab',
    'sidebar.right.pane.tab.title',
  ])
  const keys = registrations.filter(item => item.options.name === 'plugins.row.config').map(item => item.options.key).sort()
  assert.deepEqual(keys, ['dsh-acpet#dsh-acpet', 'dsh-acpet#dsh-acpet-kennel'])
  const title = registrations.find(item => item.options.name === 'sidebar.right.pane.tab.title')
  assert.equal(title.options.key, 'dsh-acpet-kennel')
  const body = registrations.find(item => item.options.name === 'sidebar.right.pane.tab')
  assert.equal(typeof body.component, 'function')
})

test('the heel switch binds to the model menu, beside the shipped team switch', async () => {
  const { registrations } = await mountClient()
  const heel = registrations.find(item => item.options.name === 'conversation.input.model.options')
  assert.ok(heel, 'the model options slot must receive the heel cell')
  assert.equal(heel.options.id, 'dsh-acpet-heel', 'a fresh id, so it sits beside agent-team instead of replacing it')
  assert.equal(heel.options.locale, 'dsh-acpet.heel')
  assert.equal(typeof heel.component, 'function')
  assert.equal(typeof heel.options.inject, 'function')
  assert.deepEqual(heel.options.inject('session-x'), { sessionId: 'session-x' })
})

// The host renders `plugins.row.config` twice with the same component: once as
// the plugins-list summary and once as the entry page. Rendering the form in
// the summary is what made the kennel settings look duplicated.
test('the kennel settings render a summary row, not a second copy of the form', async () => {
  const { registrations } = await mountClient()
  const page = registrations.find(item => item.options.name === 'plugins.row.config' && item.options.key === 'dsh-acpet#dsh-acpet-kennel')
  assert.ok(page, 'the kennel row must register its settings page')
  const state = {
    status: 'ready',
    value: { maxRunningPerSession: 9, maxRunningGlobal: 20, allowAdopt: true, stopGraceMs: 15000, boardRefreshMs: 1500 },
    writable: true,
    revision: 1,
  }
  const summary = page.component({ view: 'summary', configForm: controller(state), t })
  assert.equal(collect(summary, 'section').length, 0, 'the list row must not render the form')
  assert.equal(collect(summary, 'input').length, 0, 'no editable controls in the summary')
  assert.match(textOf(summary), /«summary»/)

  const full = page.component({ view: 'page', configForm: controller(state), t })
  assert.equal(collect(full, 'section').length, 3, 'limits, behaviour and the state-file note')
  assert.ok(collect(full, 'input').length >= 4, 'the page still carries its controls')
})

const t = key => '«' + key + '»'

/** The `configForms.get()` controller shape our own registration injects. */
function controller(state, mutate = async () => true) {
  return { getSnapshot: () => state, subscribe: () => () => {}, mutate, set: async () => true, unset: async () => true }
}

// The production shape is the controller: `apply` injects `configForms.get(id)`,
// and reading only `{ state }` there is exactly how the page went empty once.
test('the page renders the same controls when handed the controller shape', async () => {
  const page = await renderPage({ view: 'page', configForm: controller(snapshot()), t })
  assert.equal(collect(page, 'section').length, 4)
  assert.ok(collect(page, 'input').length >= 5)
  assert.equal(collect(page, 'select').length, 3)
})

test('both form shapes report the same agent values', async () => {
  const fromPair = await renderPage({ view: 'page', configForm: { state: snapshot(), mutate: async () => true }, t })
  const fromController = await renderPage({ view: 'page', configForm: controller(snapshot()), t })
  assert.equal(textOf(fromPair), textOf(fromController))
})

test('the config page renders every control, not just its action row', async () => {
  const page = await renderPage({ view: 'page', configForm: { state: snapshot(), mutate: async () => true }, t })
  const sections = collect(page, 'section')
  assert.equal(sections.length, 4, 'agents, default, probe and wait sections')
  assert.deepEqual(sections.map(section => section.props['data-dsh-acpet-section']), ['agents', 'default', 'probe', 'wait'])
  assert.ok(collect(page, 'input').length >= 5, 'text and number inputs')
  assert.equal(collect(page, 'textarea').length, 1, 'candidates editor')
  assert.equal(collect(page, 'select').length, 3, 'default agent and the two depth selects')
  assert.equal(where(page, node => node.props.role === 'switch').length, 2, 'the two toggles')
  assert.equal(collect(page, 'button').length >= 5, true, 'add agent plus the action row')
})

test('the page shows the configured agent and its values', async () => {
  const page = await renderPage({ view: 'page', configForm: { state: snapshot(), mutate: async () => true }, t })
  const text = textOf(page)
  assert.match(text, /omp/)
  const inputs = collect(page, 'input')
  const values = inputs.map(input => input.props.value)
  assert.ok(values.includes('omp'), 'agent id is bound')
  assert.ok(values.includes('120000'), 'prompt wait is bound')
  assert.ok(collect(page, 'textarea')[0].props.value.includes('C:/bin/omp.exe'), 'candidates are bound line by line')
})

test('a target with no form still renders a readable notice', async () => {
  const page = await renderPage({ view: 'page', t })
  assert.match(textOf(page), /«noForm»/)
})

test('the summary view is a one-liner, not the form', async () => {
  const page = await renderPage({ view: 'summary', configForm: { state: snapshot(), mutate: async () => true }, t })
  assert.equal(collect(page, 'section').length, 0)
  assert.equal(collect(page, 'input').length, 0)
  assert.equal(page.type, 'span')
})

test('an unavailable namespace explains itself instead of rendering an empty form', async () => {
  const page = await renderPage({
    view: 'page',
    configForm: { state: snapshot({ status: 'unavailable', value: undefined }), mutate: async () => true },
    t,
  })
  assert.match(textOf(page), /«unavailable»/)
  assert.equal(collect(page, 'input').length, 0)
})

test('a read-only host disables every control', async () => {
  const page = await renderPage({ view: 'page', configForm: { state: snapshot({ writable: false }), mutate: async () => true }, t })
  assert.match(textOf(page), /«readOnly»/)
  const inputs = collect(page, 'input')
  assert.equal(inputs.length > 0, true)
  assert.equal(inputs.every(input => input.props.disabled === true), true)
  const selects = collect(page, 'select')
  assert.equal(selects.every(select => select.props.disabled === true), true)
})

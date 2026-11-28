/**
 * Install smoke test: import the plugin through the profile's node_modules link
 * and run its entry against a fake harness context, asserting the tool surface.
 */
import { createRequire } from 'node:module'
const registered = []
const ctx = {
  subprocess: { spawn: spec => { throw new Error('spawn not expected in smoke test') }, resolveExecutable: async command => command },
  workingDirectory: { defaultDirectory: process.cwd() },
  tools: { register: definition => { registered.push(definition.name); return () => {} } },
  systemPrompt: { section: () => () => {} },
  effect: fn => { fn(); return () => {} },
  get: () => undefined,
}
const module = await import('dsh-acpet')
await module.apply(ctx, { targets: [{ id: 'omp', command: 'omp', args: ['acp'] }], defaultTarget: 'omp' })
const expected = ['acp_agents', 'acp_probe', 'acp_connect', 'acp_session', 'acp_prompt', 'acp_cancel', 'acp_status', 'acp_updates', 'acp_subagents', 'acp_answer', 'acp_disconnect']
const missing = expected.filter(name => !registered.includes(name))
console.log(JSON.stringify({ name: module.name, inject: module.inject, registered, missing }))
process.exit(missing.length === 0 ? 0 : 1)

#!/usr/bin/env node
/**
 * Validate cordis.patch.yml the way the app consumes it: parse the YAML, extract
 * this plugin's insert entry, and run the plugin entry with exactly that config
 * against a fake harness context. Requires js-yaml from the desktop profile's
 * node_modules (development-only; the plugin itself has no dependencies).
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const profile = process.env.ACPET_PROFILE_DIR ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'profiles', 'desktop')
const globalDsh = join(process.env.APPDATA ?? process.env.XDG_CONFIG_HOME ?? '', 'npm', 'node_modules', '@deepseek-ai', 'dsh')

let yaml
for (const base of [profile, globalDsh, root]) {
  try { yaml = createRequire(join(base, 'package.json'))('js-yaml'); break } catch { /* try the next base */ }
}
if (!yaml) {
  process.stderr.write('js-yaml not resolvable from ' + profile + ', ' + globalDsh + ' or the project; skipping patch validation\n')
  process.exit(0)
}

const patch = yaml.load(await readFile(join(root, 'cordis.patch.yml'), 'utf8'))
const entry = (Array.isArray(patch) ? patch : []).flatMap(item => item?.insert ?? []).find(item => item?.id === 'dsh-acpet')
if (!entry) throw new Error('no dsh-acpet insert entry in cordis.patch.yml')

const registered = []
const ctx = {
  subprocess: { spawn: () => { throw new Error('spawn not expected') }, resolveExecutable: async command => command },
  workingDirectory: { defaultDirectory: process.cwd(), get: () => process.cwd() },
  tools: { register: definition => { registered.push(definition.name); return () => {} } },
  systemPrompt: { section: () => () => {} },
  effect: fn => { fn(); return () => {} },
  get: () => undefined,
}
const module = await import('dsh-acpet')
await module.apply(ctx, entry.config ?? {})
const expected = ['acp_agents', 'acp_probe', 'acp_connect', 'acp_session', 'acp_prompt', 'acp_cancel', 'acp_status', 'acp_updates', 'acp_subagents', 'acp_answer', 'acp_disconnect']
const missing = expected.filter(name => !registered.includes(name))
console.log(JSON.stringify({ patchEntries: patch.length, pluginConfigKeys: Object.keys(entry.config ?? {}), registered, missing }, null, 2))
process.exit(missing.length === 0 ? 0 : 1)

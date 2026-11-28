/**
 * dsh-acpet: an ACP (Agent Client Protocol v1) client plugin for DSH.
 *
 * The plugin contributes one capability: operating external coding agents — and
 * the subagents they expose — as blocking or background work, with honest,
 * dynamically probed knowledge of what each server actually implements.
 *
 * Configuration lives in the Loader entry's Config: `cordis.patch.yml` remains
 * the single source of truth, and fields marked `.volatile()` are the ones the
 * plugin page may edit without restarting the plugin.
 * @module dsh-acpet
 */

import Schema from '@deepseek-ai/schemastery'
import { createTranscriptStore } from './host/transcript.js'
import { createRegistry } from './host/registry.js'
import { createProber } from './host/prober.js'
import { createService } from './host/service.js'
import { createTools } from './host/tools.js'
import { createHarnessSpawnAdapter } from './host/transport.js'
import { createAutoProbe } from './host/autoprobe.js'
import { cfg, configuredTargets, isPathChanged } from './host/config.js'
import { setShared } from './host/shared.js'

export const name = 'dsh-acpet'
export const inject = ['tools', 'systemPrompt', 'workingDirectory', 'subprocess']

const DEPTHS = ['declare', 'shallow', 'full']

/**
 * Plugin configuration.
 *
 * The fields marked `.volatile()` are exposed by the settings service and are
 * written back into the active profile's patch by the configuration editor:
 * `targets`, `defaultTarget`, the prompt wait window, and the probe policy.
 * Ordinary fields stay in `cordis.patch.yml` and take effect at the next
 * activation, which is why transport timeouts are not editable in the page.
 */
export const Config = Schema.object({
  targets: Schema.array(Schema.object({
    id: Schema.string().description('Target id used by tools and sessions.'),
    command: Schema.string().description('Executable name or absolute path.'),
    title: Schema.string(),
    args: Schema.array(Schema.string()).default([]),
    candidates: Schema.array(Schema.string()).default([]).description('Ordered fallback executables.'),
    env: Schema.dict(Schema.string()).default({}),
  })).default([]).volatile().description('ACP servers this client can drive.'),

  defaultTarget: Schema.string().volatile().description('Target used when a call names none.'),

  connectTimeoutMs: Schema.number().default(20000),
  requestTimeoutMs: Schema.number().default(60000),
  promptWaitMs: Schema.number().default(120000).volatile(),
  maxPromptWaitMs: Schema.number().default(1800000).volatile(),

  dataDir: Schema.string().default('dsh-acpet-data').description('Relative to $DSH_HOME; an absolute path wins.'),

  probe: Schema.object({
    defaultDepth: Schema.union(DEPTHS).default('shallow').volatile(),
    staleAfterMs: Schema.number().default(604800000),
    deepTimeoutMs: Schema.number().default(90000),
    autoProbe: Schema.boolean().default(true).volatile().description('Probe every target once at DSH startup.'),
    autoProbeDepth: Schema.union(DEPTHS).default('shallow').volatile(),
    autoProbeDelayMs: Schema.number().default(4000),
    hintOnError: Schema.boolean().default(true).volatile().description('End capability errors with a refresh recommendation.'),
    cache: Schema.boolean().default(true),
  }).default({}),

  policy: Schema.object({
    permissions: Schema.union(['allow_once', 'allow_always', 'deny', 'ask']).default('allow_once'),
    fs: Schema.object({
      read: Schema.boolean().default(true),
      write: Schema.boolean().default(true),
      strictRoots: Schema.boolean().default(true),
      maxBytes: Schema.number().default(1048576),
    }).default({}),
    terminal: Schema.object({
      enabled: Schema.boolean().default(true),
      maxSessions: Schema.number().default(4),
      maxBytes: Schema.number().default(262144),
      timeoutMs: Schema.number().default(600000),
    }).default({}),
    elicit: Schema.union(['cancel', 'decline', 'ask']).default('cancel'),
  }).default({}),

  limits: Schema.object({
    maxSessionsPerConnection: Schema.number().default(32),
    maxEventsPerSession: Schema.number().default(4000),
    maxEventBytes: Schema.number().default(262144),
    maxTranscriptBytes: Schema.number().default(2097152),
  }).default({}),

  jobs: Schema.object({ enabled: Schema.boolean().default(true) }).default({}),
})

/** Prompt text that teaches the model the operating order and the honest limits. */
function promptText(config) {
  const targets = configuredTargets(config).map(target => target.id).join(', ') || 'none configured'
  const autoProbe = cfg(config, 'probe', 'autoProbe') !== false
  return [
    'dsh-acpet: you can operate external ACP (Agent Client Protocol) agents — targets: ' + targets + '.',
    'Order: acp_agents (what exists) → acp_probe (what the server really implements; declare is free, shallow adds session probes, deep spends one prompt) → acp_connect/acp_prompt (do work). Capability verdicts carry their evidence; never assume a method works because a doc says so.',
    'Capability facts are probed automatically at DSH startup (shallow, cache-respecting' + (autoProbe ? '' : '; currently disabled by config') + '). Refresh them by hand with acp_probe { refresh: true }; when a capability error ends with a strong recommendation, run that refresh before assuming anything.',
    'acp_prompt blocking waits at most waitMs and returns state "running" when the window closes — the turn keeps running, so poll acp_status or acp_cancel. background:true hands the turn to a harness job; read it with the jobs tool.',
    'Subagents are child sessions the agent announces: inspect with acp_subagents (list/get), cancel only when the child advertised cancel. Clients cannot prompt a child session; ask the parent instead.',
    'Permission requests default to allow_once; use policy "deny"/"ask" and acp_answer to hold or refuse agent tool calls, and acp_updates to audit everything that happened.',
    'Nothing here is a security boundary: the ACP process runs with its own tools and filesystem access. Report observable facts, not intentions.',
  ].join('\n')
}

/**
 * Plugin entry point.
 * @param {object} ctx - harness context.
 * @param {object} [config] - Config resolved by the Loader; volatile fields are refs.
 */
export async function apply(ctx, config = {}) {
  const transcript = createTranscriptStore({
    maxEvents: cfg(config, 'limits', 'maxEventsPerSession') ?? 4000,
    maxEventBytes: cfg(config, 'limits', 'maxEventBytes') ?? 262144,
    maxTranscriptBytes: cfg(config, 'limits', 'maxTranscriptBytes') ?? 2097152,
  })
  const spawn = createHarnessSpawnAdapter(ctx.subprocess)
  const registry = createRegistry({ ctx, config, transcript, spawn })
  const prober = createProber({ registry, transcript, config })
  const autoProbe = createAutoProbe({ config, registry, prober })

  const service = createService({ ctx, config, transcript, registry, prober, autoProbe })
  const unregisterTools = createTools(service, { config }).map(definition => ctx.tools.register(definition))
  ctx.systemPrompt.section({ name: 'dshAcpet', order: 0, text: () => promptText(config) })

  // The Kennel row borrows the resolved targets and a fresh registry from this
  // row: one definition of what a target is, one connection table per dog.
  // Sibling rows cannot see each other's provided services, so the bridge is
  // the shared module slot; either side may be absent.
  const core = {
    config,
    defaultTargetId: () => registry.defaultTargetId(),
    createRegistry: () => createRegistry({ ctx, config, transcript, spawn }),
    async probeCapability(targetId) {
      const result = await prober.probe({ target: targetId, depth: 'shallow', refresh: false })
      const verdicts = result?.capability?.verdicts ?? []
      return {
        supported: verdicts.filter(item => item.verdict === 'supported').map(item => item.method),
        evidence: {
          at: Date.now(),
          version: result?.agentInfo?.version ?? null,
          mismatches: (result?.capability?.mismatches ?? []).length,
          quirks: (result?.capability?.quirks ?? []).length,
          depth: result?.depth ?? null,
        },
      }
    },
  }
  const releaseShared = setShared('acpetCore', core)
  if (typeof ctx.provide === 'function') ctx.provide('acpetCore', core)

  // The settings page commits volatile values into the running fiber and emits
  // the exact changed paths. The registry rebuilds its target list from the
  // refs; only a material change closes a live connection.
  const onVolatile = paths => {
    if (isPathChanged(paths, 'targets')) {
      void registry.applyTargetChange(registry.refreshTargets()).catch(() => {})
      autoProbe.schedule('targets-changed')
      return
    }
    if (isPathChanged(paths, 'probe', 'autoProbe')) {
      if (cfg(config, 'probe', 'autoProbe') === false) autoProbe.cancel()
      else autoProbe.schedule('targets-changed')
      return
    }
    if (isPathChanged(paths, 'probe', 'autoProbeDepth') || isPathChanged(paths, 'probe', 'defaultDepth')) {
      autoProbe.schedule('targets-changed')
    }
  }
  if (typeof ctx.on === 'function') ctx.on('loader/volatile-update', onVolatile)

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      autoProbe.dispose()
      for (const dispose of unregisterTools) dispose?.()
      releaseShared()
      void registry.disposeAll().catch(() => {})
    })
  }

  autoProbe.schedule('startup')
}

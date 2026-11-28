# dsh-acpet

[中文](README.md) | English

A DSH plugin that turns the **ACP (Agent Client Protocol, v1)** client into a set of `acp_*` tools, so DSH can drive other coding agents on this machine — **blocking or in the background** (defaults: `omp` and `opencode`) — and **dynamically probe** what each server really implements. When a server exposes subagent child sessions, the plugin can inspect them and, where the capability allows, cancel them.

> Naming note: people sometimes say "Agent Communication Protocol", but these two CLIs implement the **Agent Client Protocol** (JSON-RPC 2.0 over stdio / NDJSON). This plugin implements the latter; the package name stays `dsh-acpet`.

## Tools (12)

| Tool | What it does |
| --- | --- |
| `acp_agents` | Lists configured targets with availability, connection state, cached capability verdicts and the startup-probe state (read-only; starts no process) |
| `acp_probe` | **Dynamic capability probing**: merges declared / observed / runtime evidence and reports mismatches and implementation quirks |
| `acp_connect` | Starts (or reuses) a process and runs `initialize`, optionally creating a session in the same call; with Kennel on, starts or reuses your **default dog** |
| `acp_session` | Session lifecycle: new / load / resume / list / close / delete / set_mode / set_config_option; accepts `dog` |
| `acp_prompt` | Sends a prompt: blocking with a wait window, or `background:true` to hand the turn to a harness job; accepts `policy` / `model` / `dog` |
| `acp_cancel` | Cancels a run, a session's foreground work, or one subagent child session when the capability allows it; accepts `dog` |
| `acp_status` | Read-only snapshot: connections, sessions, runs, pending requests, terminals, usage, subagents, diagnostics, probe cache |
| `acp_updates` | Incremental event reads by `seq` cursor; **a read never starts an agent just to show history**, and history stays readable after a disconnect (`connectionId: null`) |
| `acp_subagents` | Inspects subagents a server exposes: list (titles, state, capabilities, tool counts) and get (a child's full projection) |
| `acp_answer` | Answers a pending permission or elicitation request, or switches a connection's permission policy |
| `acp_disconnect` | Closes sessions and terminates the process; with Kennel on it **stops your default dog** (the record survives), and `force:true` terminates immediately |
| `acp_kennel` | **The pack**: list / start / stop / restart / adopt / rename / prune / forget / status (see below) |

## Blocking and background work

- **Blocking**: `acp_prompt` waits at most `waitMs` (default 120 s). When the window closes it returns `state:"running"` plus a `runId` — **the turn keeps running on the server**; follow it with `acp_status` and end it with `acp_cancel`.
- **Background**: `background:true` calls `ctx.jobs.start({kind:'acp-run'})` and returns a `jobId`; progress goes to the job ring so the harness jobs tool can read it, and the job settles with the turn's stop reason.

## Dynamic capability probing

Three evidence sources, newer evidence wins:

1. **declared** — what `initialize` reports (the protocol says "absent means unsupported").
2. **observed** — real calls to optional methods on **scratch sessions the client creates** (shallow costs nothing; full also probes load/resume; only `deep:true` sends a very short prompt).
3. **runtime** — every real call writes back (success upgrades, `-32601` downgrades).

Verdicts carry their source and evidence; when declaration and observation conflict, **both** are kept as a mismatch. The cache is keyed by an executable path + argv + file mtime/size fingerprint (stale after 7 days by default), so a version bump never inherits old conclusions.

The cache is **profile-scoped**: `$DSH_HOME/dsh-acpet-data/capabilities.json` (default `~/.dsh/dsh-acpet-data/`), because verdicts describe a build, not a workspace. Older per-workspace caches are no longer read.

## Configuration and the settings page

- **Cordis is the single source of truth**: every value comes from the composed config of the Loader entry `dsh-acpet` — the bundle's `cordis.patch.yml` is the default layer and the profile's `~/.dsh/profiles/<name>/cordis.patch.yml` is the override layer.
- The plugin page (**Plugins → dsh-acpet → Configure**) is a projection of that config: reads go through DSH's settings mirror, writes go settings → configuration editor and land in the profile override, with a revision fence and full Config validation. The plugin keeps no second copy and caches no values.
- Editable on the page (`.volatile()`, applied immediately without restarting the plugin): `targets` (the agent list), `defaultTarget`, `promptWaitMs`, `maxPromptWaitMs`, `probe.autoProbe`, `probe.autoProbeDepth`, `probe.defaultDepth`, `probe.hintOnError`.
- Everything else (`connectTimeoutMs`, `requestTimeoutMs`, `dataDir`, `probe.staleAfterMs`, `probe.deepTimeoutMs`, `policy.*`, `limits.*`, `jobs.*`) stays in `cordis.patch.yml`; those are ordinary fields and take effect on the next activation.
- An empty `targets` list falls back to the built-in `omp` / `opencode` definitions, so clearing the list on the page restores those defaults. Changing a target's `command/args/candidates/env` closes the live connection and records why in diagnostics; a title-only edit does not reconnect.

## Startup self-probing

- After DSH starts (once the plugin's `apply` returns) it waits `probe.autoProbeDelayMs` (4 s by default) and probes every configured target **sequentially**, `shallow` by default and never `deep` — no model tokens are spent.
- The cache is consulted first: a hit starts no process; only a miss launches the server. A target whose executable cannot be resolved is marked `failed` and is not spawned.
- It never blocks startup; one failing target only adds a diagnosis and a state, leaving other targets alone; plugin unload, HMR, or turning the switch off aborts a probe in flight.
- Turn it off with `probe.autoProbe: false` (or the page switch). Manual refresh stays available to agents through `acp_probe { refresh: true }`.
- The state is visible per target under `acp_agents.autoProbe` and at the top level of `acp_status.autoProbe` (`running` / `done` / `failed` / `aborted` / `idle`, with `trigger`, `cached`, duration and mismatch/quirk counts).

## Kennel (the pack)

Kennel is this bundle's **second component** (Loader row `dsh-acpet/kennel`) and can be enabled or disabled independently of the tool row. It keeps ACP agent processes as "dogs" — named, started, stopped, restarted, adopted and pruned — with a **read-only** board in the right sidebar. **Only the model starts and stops dogs**; humans only watch.

- **Default (Kennel off)**: each session gets one implicit dog on demand whose cwd is that session's working directory; behaviour is exactly the 0.1 behaviour.
- **Kennel on**: a session may keep a pack; tools accept an optional `dog`, defaulting to the session's default dog; `acp_connect` / `acp_disconnect` start and stop that default dog.
- **Names**: `base_<epoch seconds in base36>`, base is lowercase kebab; `rename` takes a base only and recomputes the stamp; names are unique across the pack (same-second collisions get `-2`); the real name is echoed back.
- **States**: `running` → `stopped` (process gone, record kept) → `dead_session` (the ACP sessions no longer exist). stop = cancel → close → terminate, with a 15 s grace before a forced kill.
- **Restart** is evidence-gated: sessions are restored only when `session/load` or `session/resume` is supported; unknown triggers one shallow probe first; otherwise the call reports why and the dog is marked `dead_session`.
- **Visibility**: your own dogs always; **stopped** dogs of *other sessions in the same workspace* (owner session `header.cwd` string-equal) are visible and `adopt`-able; other sessions' running dogs are invisible. A dog's `cwd` is its execution directory and plays no part in visibility.
- **Persistence**: `$DSH_HOME/dsh-acpet-data/kennel.<profile>.json` (atomic write). A corrupt document is moved to `.corrupt-<ts>`, rebuilt, and reported; **implicit dogs are never persisted**.
- **Cleanup**: stopped records have no TTL; `prune` (by default only `dead_session`; ordinary stopped dogs need an explicit `state`) and `forget` are explicit. Nothing is restarted automatically after a host restart.
- **Limits**: 8 running per session / 16 per host by default (editable on the Kennel page); exceeding a limit is refused with the candidates that could be stopped.
- **Board**: right-sidebar tab, seven columns (name / target / state / owner / dog cwd / last probe / in-flight), an "adoptable" section collapsed by default, a `stale` badge with exponential reconnect backoff, and an explicit "not enabled" state.
- **Transport**: SSE at `/acpet/kennel/stream` over DSH's own HTTP server. Every request passes `ctx.connection.requestRejection` (Host/Origin fence + signed cookie) and then a single-use ticket (30 s, bound to one session). Frames are `snapshot` / `delta` with `seq` (a gap forces a reconnect and a fresh snapshot) plus a 15 s heartbeat. `/acpet/kennel/ticket` issues tickets.
- **Telling the model**: the Kennel row registers a stable system-prompt section; "a dog stopped" style changes are queued as a one-shot note delivered with that session's next `acp_kennel` result (`AssembleContext` carries no session, so per-session prompt injection is not available).

## Walker

Heel is a session-level "this dog must have someone alongside it" mode. The `walk` action of `acp_kennel` spawns a dedicated subagent (a Walker) that **drives** one dog, instead of the owner watching it by hand.

- **Composition**: `walk` mints a recognisable `childId`, and at `agent/created` the new child receives three prompt sections (rules / binding / done criteria) plus a `tools.restrict` allowlist (`acp_*` + read-only). **No agent preset is involved**, so it stays a real subagent with the 8-active limit and result delivery.
- **Who becomes a walker**: with Heel and Team both on, every newly created subagent is composed the same way (type replacement); with only Heel on, only the children spawned by `walk` (recognised by the `session-walker-` prefix).
- **Three dog sources**: a new dog by default; an explicit `dog` to reuse a running one; `resumeFrom` to create a new dog while loading/resuming the old dog's ACP sessions (strict evidence gate — refused with the evidence when unsupported).
- **Supervision**: every 8 seconds the host polls each dog's transcript cursors; when idle (60 min), a finished turn without evidence (two-minute grace), out-of-scope, or five no-progress rounds fire, the **facts** are pushed to the still-live walker, which decides what to do (a signal repeats at most once a minute).
- **Evidence**: before claiming completion the walker must call `acp_kennel report { dog, evidence, done: true }`; command output, a test result, or a diff is required.
- **Interventions**: prompt/continue, cancel the current turn, stop the dog, report. **No restart**, no writing code. Completion requires reproducible evidence (command output / test result / file diff).
- **Visibility**: the dog still belongs to its owner; `walk` registers the walker session as the dog's **trustee**, so the walker can see and drive it without changing what the owner sees.
- **State**: Heel lives in the `heel` map of `kennel.<profile>.json` (session-scoped, durable); walker relationships are memory-only, so a restart rebuilds nothing and the dog comes back as `stopped`.

The human's switch sits in the **model / reasoning menu**, next to "Enable agent teamwork" and built from the same primitives and row shape; the board title keeps a shortcut; the model's switch is `acp_kennel { action: "heel" }`.

Config (volatile): `walkIdleMinutes` (60), `walkStallRounds` (5), `walkSoftCap` (4), `walkModel`.

## Error hints and manual refresh

When a capability verdict may be stale (a method was refused, the protocol does not match, the executable no longer resolves, spawning failed), the tool error message **ends with** a fixed recommendation that contains a copyable call:

```
Strong recommendation: run acp_probe with {"target":"omp","depth":"shallow","refresh":true} now ...
```

It applies to `ACP_METHOD_UNSUPPORTED`, `ACP_PROTOCOL_MISMATCH`, `ACP_UNAVAILABLE` and `ACP_SPAWN_FAILED`. Run conflicts, timeouts, unknown sessions, auth failures and argument errors **never** carry it — refreshing would not help. Disable it with `probe.hintOnError: false`.

## Install (desktop profile)

1. Quit DSH Desktop completely.
2. **Install the plugin's own dependencies first**: run `pnpm install` inside the plugin directory. A `link:` install does not install dependencies for the linked package, and the Host half needs `@deepseek-ai/schemastery` to declare `Config`. Packaged installs (npm, or `install_bundle` from a local directory) bring dependencies along, so this step is unnecessary there.
3. In `~/.dsh/profiles/desktop/package.json`, add `"dsh-acpet": "link:/absolute/path/to/dsh-acpet"` to `dependencies` and add `"dsh-acpet"` to `dsh.profile.bundles`.
4. Run `pnpm install` in the profile directory.
5. Start DSH Desktop: a new session shows the 11 `acp_*` tools, and **Plugins → dsh-acpet → Configure** shows the configuration page (a new `Config` / `dsh.client` is read only after DSH restarts).

Configuration lives in `cordis.patch.yml` (timeouts, permission policy, limits, probing). `targets` is left empty by default so the built-in `omp` / `opencode` definitions apply (their fallback candidates are derived from the current user's home), and you can edit them on the plugin page. See "Configuration and the settings page" above for the layering rules.

## Testing

```bash
node scripts/test.mjs            # unit + integration (mock ACP server, no network, no tokens)
node scripts/verify-targets.mjs  # resolve and start every target the production way, checking candidate fallback
node scripts/validate-patch.mjs  # parse cordis.patch.yml with the profile's js-yaml and load the plugin with it (run from the profile directory)
node scripts/probe.mjs --target omp --depth shallow
node scripts/conformance.mjs     # real machines: omp then opencode, writes reports/conformance.md
ACPET_REAL=1 ACPET_TARGET=omp node --test test/real/real.test.js
ACPET_REAL=1 ACPET_TARGET=opencode ACPET_MODEL=opencode/deepseek-v4.1-flash-free node --test test/real/real.test.js
```

`targets` supports ordered `candidates` fallback: a bare `opencode` may resolve first to a broken shim on PATH (a bun remap that lost its target) or a `.cmd` shim, so real package paths can be listed after the plain name; a failed connection tries the next candidate and records the evidence in `attempts`.

Test coverage (mock profiles `full/minimal/lying-declared/silent-impl/auth-required/v2/malformed` plus scenarios `default/permission/cancel/slow/subagent/no-announce/tools`): initialize negotiation and version rejection, the eight session methods, prompt streaming, the wait window and late settlement, cancellation with pending permissions forced to `cancelled`, the three permission paths, fs and terminal root-set refusal, elicitation, subagent announcements/patches/session messages/unannounced diagnostics, tolerance of malformed frames, the three probe depths and caching, the jobs bridge, and tool schema validation. Added coverage: Config defaults and volatile paths, `cfg()` dereferencing, target normalization, volatile path-change matching, live target updates and connection closing, startup self-probing (serial/cache/unavailable/abort/manual), serialized concurrent probes with connection ownership, and the error-hint codes and switch. The client half is rendered for real as well: the configuration page must produce every control, for both form shapes the host can hand it.

## Security boundary

- An ACP process runs with its own tools and filesystem permissions; this plugin is not a sandbox.
- The client declares only the fs/terminal capabilities it actually implements; `fs/*` and `terminal/create` paths must stay inside the session root set, and out-of-root paths are **refused** rather than skipped.
- The same `requestId` can be pending on two connections (JSON-RPC ids are per connection); `acp_answer` refuses to guess, lists the candidates, and requires an explicit `connectionId`.
- The permission policy defaults to `allow_once` (a headless client that refuses everything leaves the agent unable to use any tool), and every answer becomes an auditable session event; switch to `deny`/`ask` and adjudicate with `acp_answer`.
- Child sessions are **read-only** by protocol: no prompt/load/close/delete; `acp_cancel` works only when the child advertised `cancel`.

## Layout

```
index.js            plugin entry (Config schema + tool registration + system prompt section + startup probe wiring)
kennel.js           Kennel row entry (provides acpetKennel, the acp_kennel tool, the SSE routes and its prompt section)
client.js           Client half: the configuration page plus the right-sidebar kennel board
locale/             en.json / zh.json: the row and detail page title/description
icon.svg            plugin row icon
host/               jsonrpc / transport / connection / client-handlers / transcript /
                    capability / capability-store / prober / policy / registry / service / tools / schema /
                    config (volatile reads) / targets (defaults and normalization) / autoprobe / hints
host/kennel/        names / state (records and visibility) / store (persistence and corruption) /
                    service (the pack) / stream (tickets, SSE frames, handlers)
test/unit           pure functions: jsonrpc, transcript, capability, policy, config, hints, volatile paths, kennel domain
test/integration    connections, probing, subagents, inbound handlers, plugin registration and service,
                    live target updates, startup self-probing, error hints, the config page and board registration,
                    the kennel service
test/real           real agents (ACPET_REAL=1)
scripts             probe / conformance / render-report / resolve-executable / test
reports/            conformance.json + conformance.md (generated, git-ignored)
```

/**
 * Model-facing ACP tools. Schemas are declarations only; the host does not
 * validate arguments for raw-registered tools, so every execute body validates
 * first and every result is projected through `make`.
 * @module dsh-acpet/tools
 */

import { S, output, make, parameters, validateArgs } from './schema.js'
import { promptBlocks } from './service.js'
import { cfg } from './config.js'
import { probeHint, markHinted } from './hints.js'

const T = S

const AGENTS_SHAPE = {
  defaultTarget: T.nullable(T.string()),
  workspace: T.string(),
  targets: T.array(T.openObject()),
  cache: T.array(T.openObject()),
}

const PROBE_SHAPE = {
  target: T.string(),
  depth: T.string(),
  deep: T.boolean(),
  cached: T.boolean(),
  cacheAt: T.nullable(T.number()),
  fingerprint: T.string(),
  resolved: T.string(),
  protocolVersion: T.nullable(T.number()),
  agentInfo: T.nullable(T.openObject()),
  authMethods: T.array(T.openObject()),
  capability: T.openObject(),
  probe: T.openObject(),
}

const CONNECT_SHAPE = {
  connectionId: T.string(),
  target: T.string(),
  reused: T.boolean(),
  resolved: T.string(),
  attempts: T.array(T.openObject()),
  fingerprint: T.string(),
  protocolVersion: T.nullable(T.number()),
  agentInfo: T.nullable(T.openObject()),
  authMethods: T.array(T.openObject()),
  capabilities: T.nullable(T.openObject()),
  session: T.nullable(T.openObject()),
}

const SESSION_SHAPE = {
  connectionId: T.string(),
  action: T.string(),
  sessionId: T.nullable(T.string()),
  detail: T.openObject(),
}

const PROMPT_SHAPE = {
  connectionId: T.string(),
  sessionId: T.nullable(T.string()),
  runId: T.nullable(T.string()),
  jobId: T.nullable(T.string()),
  state: T.string(),
  stopReason: T.nullable(T.string()),
  jobHint: T.nullable(T.string()),
  summary: T.nullable(T.openObject()),
}

const CANCEL_SHAPE = {
  connectionId: T.string(),
  sessionId: T.nullable(T.string()),
  runId: T.nullable(T.string()),
  childId: T.nullable(T.string()),
  cancelled: T.boolean(),
}

const STATUS_SHAPE = {
  workspace: T.string(),
  connections: T.array(T.openObject()),
  autoProbe: T.openObject(),
  sessions: T.array(T.openObject()),
  diagnostics: T.array(T.openObject()),
  probeCache: T.array(T.openObject()),
}

const UPDATES_SHAPE = {
  connectionId: T.nullable(T.string()),
  sessionId: T.string(),
  since: T.number(),
  nextSeq: T.number(),
  truncated: T.boolean(),
  events: T.array(T.openObject()),
  session: T.nullable(T.openObject()),
}

const SUBAGENTS_SHAPE = {
  connectionId: T.nullable(T.string()),
  action: T.string(),
  sessionId: T.string(),
  count: T.number(),
  subagentsExposed: T.boolean(),
  children: T.array(T.openObject()),
  child: T.nullable(T.openObject()),
}

const ANSWER_SHAPE = {
  connectionId: T.string(),
  autoPolicy: T.nullable(T.string()),
  requestId: T.nullable(T.string()),
  kind: T.nullable(T.string()),
  answered: T.nullable(T.string()),
  optionId: T.nullable(T.string()),
  pending: T.array(T.openObject()),
}

const DISCONNECT_SHAPE = {
  connectionId: T.string(),
  target: T.nullable(T.string()),
  closed: T.boolean(),
  forced: T.boolean(),
  closedSessions: T.array(T.string()),
}

const PROMPT_CONTENT = {
  oneOf: [
    { type: 'string' },
    { type: 'array', maxItems: 32, items: { type: 'object', additionalProperties: true } },
  ],
}

const TARGET = { type: 'string', maxLength: 64, allowEmpty: false }
const DOG = { type: 'string', maxLength: 128, allowEmpty: false }
const SESSION_ID = { type: 'string', maxLength: 256, allowEmpty: false }

const DEPTH = { type: 'string', enum: ['declare', 'shallow', 'full'] }
const PERMISSION = { type: 'string', enum: ['allow_once', 'allow_always', 'deny', 'ask'] }

/**
 * Build the tool list bound to one service instance.
 *
 * Every `execute` is wrapped with the capability-refresh hint: the hint policy
 * lives in one place, so no individual tool has to remember it and the message
 * suffix can never drift between tools.
 * @param {object} service - orchestration service.
 * @param {object} [options] - plugin config for the hint policy.
 * @returns {object[]} tool definitions.
 */
export function createTools(service, options = {}) {
  const tools = [
    {
      name: 'acp_agents',
      description: 'List configured ACP targets (omp, opencode, …) with executable availability, live connection state and cached capability findings. Read-only: it never starts a process. Use acp_probe to detect what a server actually implements.',
      parameters: parameters({}, []),
      output: output(AGENTS_SHAPE),
      async execute(_args, exec) {
        validateArgs({ type: 'object', properties: {}, additionalProperties: false }, _args ?? {})
        return make(AGENTS_SHAPE, await service.agents(exec.agent))
      },
    },
    {
      name: 'acp_probe',
      description: 'Dynamically detect an ACP server\'s real capabilities: declaration from initialize, observations from exercising optional methods on throwaway sessions, and declared-versus-observed mismatches. depth declare is free (no session), shallow adds session/list, set_mode, set_config_option, close and delete probes, full also probes load/resume. deep:true sends one short model prompt (costs tokens) to observe update kinds and subagent exposure. Results are cached by build fingerprint unless refresh is true.',
      parameters: parameters({
        target: TARGET,
        depth: DEPTH,
        deep: { type: 'boolean' },
        refresh: { type: 'boolean' },
        cwd: { type: 'string', maxLength: 1024 },
      }, []),
      output: output(PROBE_SHAPE),
      async execute(args, exec) {
        validateArgs({ type: 'object', properties: { target: TARGET, depth: DEPTH, deep: { type: 'boolean' }, refresh: { type: 'boolean' }, cwd: { type: 'string', maxLength: 1024 } }, additionalProperties: false }, args ?? {})
        return make(PROBE_SHAPE, await service.probe(exec.agent, args ?? {}))
      },
    },
    {
      name: 'acp_connect',
      description: 'Start (or reuse) an ACP server process and negotiate initialize. Optionally create a session in the same call. With the Kennel component enabled this starts or reuses your default dog instead. Returns the agent identity, protocol version, auth methods and the capability summary. Idempotent per target while the process lives.',
      parameters: parameters({
        target: TARGET,
        dog: DOG,
        cwd: { type: 'string', maxLength: 1024 },
        session: { oneOf: [{ type: 'boolean' }, { type: 'object', additionalProperties: true }] },
      }, []),
      output: output(CONNECT_SHAPE),
      async execute(args, exec) {
        validateArgs({ type: 'object', properties: { target: TARGET, dog: DOG, cwd: { type: 'string', maxLength: 1024 }, session: { oneOf: [{ type: 'boolean' }, { type: 'object', additionalProperties: true }] } }, additionalProperties: false }, args ?? {})
        const result = await service.connect(exec.agent, args ?? {})
        return make(CONNECT_SHAPE, { ...result, attempts: result.attempts ?? [] })
      },
    },
    {
      name: 'acp_session',
      description: 'Session lifecycle on one ACP connection, one action per protocol method: new, load (replays history), resume (no replay), list, close, delete, set_mode, set_config_option (model or reasoning level). Methods the server demonstrably lacks are refused with ACP_METHOD_UNSUPPORTED plus the evidence source.',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        target: TARGET,
        dog: DOG,
        action: { type: 'string', enum: ['new', 'load', 'resume', 'list', 'close', 'delete', 'set_mode', 'set_config_option'] },
        sessionId: SESSION_ID,
        cwd: { type: 'string', maxLength: 1024 },
        additionalDirectories: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1024 } },
        systemPrompt: { type: 'string', maxLength: 32768 },
        mcpServers: { type: 'array', maxItems: 16, items: { type: 'object', additionalProperties: true } },
        modeId: { type: 'string', maxLength: 128 },
        configId: { type: 'string', maxLength: 128 },
        value: { oneOf: [{ type: 'string', maxLength: 256 }, { type: 'boolean' }] },
        cursor: { type: 'string', maxLength: 1024 },
      }, ['action']),
      output: output(SESSION_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            target: TARGET,
            dog: DOG,
            action: { type: 'string', enum: ['new', 'load', 'resume', 'list', 'close', 'delete', 'set_mode', 'set_config_option'] },
            sessionId: SESSION_ID,
            cwd: { type: 'string', maxLength: 1024 },
            additionalDirectories: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1024 } },
            systemPrompt: { type: 'string', maxLength: 32768 },
            mcpServers: { type: 'array', maxItems: 16, items: { type: 'object', additionalProperties: true } },
            modeId: { type: 'string', maxLength: 128 },
            configId: { type: 'string', maxLength: 128 },
            value: { oneOf: [{ type: 'string', maxLength: 256 }, { type: 'boolean' }] },
            cursor: { type: 'string', maxLength: 1024 },
          },
          required: ['action'],
          additionalProperties: false,
        }, args ?? {})
        const result = await service.session(exec.agent, args ?? {})
        const { connectionId, action, ...detail } = result
        return make(SESSION_SHAPE, { connectionId, action, sessionId: detail.sessionId ?? null, detail })
      },
    },
    {
      name: 'acp_prompt',
      description: 'Send a prompt to an ACP agent session and either wait for the turn to end (blocking) or hand it to a harness background job (background:true). Blocking waits at most waitMs; on a closed window the turn keeps running and the result is state:"running" with the runId. Without sessionId a session is created first. policy overrides the permission mode for this turn.',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        target: TARGET,
        dog: DOG,
        sessionId: SESSION_ID,
        cwd: { type: 'string', maxLength: 1024 },
        additionalDirectories: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1024 } },
        prompt: PROMPT_CONTENT,
        waitMs: { type: 'integer', min: 0, max: 3600000 },
        background: { type: 'boolean' },
        policy: PERMISSION,
        model: { type: 'string', maxLength: 256 },
      }, ['prompt']),
      output: output(PROMPT_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            target: TARGET,
            dog: DOG,
            sessionId: SESSION_ID,
            cwd: { type: 'string', maxLength: 1024 },
            additionalDirectories: { type: 'array', maxItems: 32, items: { type: 'string', maxLength: 1024 } },
            prompt: PROMPT_CONTENT,
            waitMs: { type: 'integer', min: 0, max: 3600000 },
            background: { type: 'boolean' },
            policy: PERMISSION,
            model: { type: 'string', maxLength: 256 },
          },
          required: ['prompt'],
          additionalProperties: false,
        }, args ?? {})
        if (promptBlocks(args.prompt) === null) throw new Error('prompt must be a string or content block array')
        return make(PROMPT_SHAPE, await service.prompt(exec.agent, exec, args ?? {}))
      },
    },
    {
      name: 'acp_cancel',
      description: 'Cancel a running prompt turn (runId), a session\'s foreground work, or one subagent child session (childId, only when that child advertised cancel support). The agent is expected to answer with stopReason "cancelled".',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        target: TARGET,
        dog: DOG,
        sessionId: SESSION_ID,
        runId: { type: 'string', maxLength: 64 },
        childId: SESSION_ID,
      }, []),
      output: output(CANCEL_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            target: TARGET,
            dog: DOG,
            sessionId: SESSION_ID,
            runId: { type: 'string', maxLength: 64 },
            childId: SESSION_ID,
          },
          additionalProperties: false,
        }, args ?? {})
        const result = await service.cancel(exec.agent, args ?? {})
        return make(CANCEL_SHAPE, { connectionId: result.connectionId, sessionId: result.sessionId ?? null, runId: result.runId ?? null, childId: result.childId ?? null, cancelled: result.cancelled === true })
      },
    },
    {
      name: 'acp_status',
      description: 'Read-only snapshot: connections, sessions, runs, pending permission/elicitation requests, terminals, usage, subagent counts, protocol diagnostics and the probe cache. This is how a background prompt\'s progress is inspected.',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        target: TARGET,
        sessionId: SESSION_ID,
        detail: { type: 'string', enum: ['summary', 'full'] },
      }, []),
      output: output(STATUS_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            target: TARGET,
            sessionId: SESSION_ID,
            detail: { type: 'string', enum: ['summary', 'full'] },
          },
          additionalProperties: false,
        }, args ?? {})
        return make(STATUS_SHAPE, await service.status(exec.agent, args ?? {}))
      },
    },
    {
      name: 'acp_updates',
      description: 'Read the bounded event log of one session from a sequence cursor: message chunks, tool calls, plans, notices, usage, config/mode changes, subagent announcements and session-directed messages, in arrival order with their kinds. Use nextSeq as the cursor for the next read.',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        target: TARGET,
        sessionId: SESSION_ID,
        since: { type: 'integer', min: 0 },
        limit: { type: 'integer', min: 1, max: 500 },
        types: { type: 'array', maxItems: 24, items: { type: 'string', maxLength: 64 } },
      }, ['sessionId']),
      output: output(UPDATES_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            target: TARGET,
            sessionId: SESSION_ID,
            since: { type: 'integer', min: 0 },
            limit: { type: 'integer', min: 1, max: 500 },
            types: { type: 'array', maxItems: 24, items: { type: 'string', maxLength: 64 } },
          },
          required: ['sessionId'],
          additionalProperties: false,
        }, args ?? {})
        return make(UPDATES_SHAPE, await service.updates(exec.agent, args ?? {}))
      },
    },
    {
      name: 'acp_subagents',
      description: 'Inspect the subagent sessions an ACP agent exposed to this client: list gives each child session\'s title, description, working directory, advertised capabilities, work state and counts; get returns that child\'s messages, tool calls, plan, usage, notices and session-directed messages. Children are read-only by protocol; acp_cancel can stop one that advertised cancel.',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        target: TARGET,
        sessionId: SESSION_ID,
        action: { type: 'string', enum: ['list', 'get'] },
        childId: SESSION_ID,
      }, ['sessionId']),
      output: output(SUBAGENTS_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            target: TARGET,
            sessionId: SESSION_ID,
            action: { type: 'string', enum: ['list', 'get'] },
            childId: SESSION_ID,
          },
          required: ['sessionId'],
          additionalProperties: false,
        }, args ?? {})
        const result = await service.subagents(exec.agent, args ?? {})
        return make(SUBAGENTS_SHAPE, {
          connectionId: result.connectionId,
          action: result.action,
          sessionId: result.sessionId,
          count: result.count ?? (result.child ? 1 : 0),
          subagentsExposed: result.subagentsExposed ?? result.child !== undefined,
          children: result.children ?? [],
          child: result.child ?? null,
        })
      },
    },
    {
      name: 'acp_answer',
      description: 'Resolve a pending request the agent sent to this client: a permission request gets an optionId (null cancels), an elicitation gets action accept/decline/cancel. With autoPolicy and no requestId, change the permission mode for that connection instead.',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        requestId: { type: 'string', maxLength: 64 },
        autoPolicy: PERMISSION,
        answer: { type: 'object', additionalProperties: true },
      }, []),
      output: output(ANSWER_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            requestId: { type: 'string', maxLength: 64 },
            autoPolicy: PERMISSION,
            answer: { type: 'object', additionalProperties: true },
          },
          additionalProperties: false,
        }, args ?? {})
        const result = await service.answer(exec.agent, args ?? {})
        return make(ANSWER_SHAPE, {
          connectionId: result.connectionId,
          autoPolicy: result.autoPolicy ?? null,
          requestId: result.requestId === undefined ? null : String(result.requestId),
          kind: result.kind ?? null,
          answered: result.answered ?? null,
          optionId: result.optionId === undefined || result.optionId === null ? null : String(result.optionId),
          pending: result.pending ?? [],
        })
      },
    },
    {
      name: 'acp_disconnect',
      description: 'Close the sessions this client created and terminate the ACP server process. With the Kennel component enabled this stops your default dog (its record survives as stopped). force:true skips session/close and stops the process immediately.',
      parameters: parameters({
        connectionId: { type: 'string', maxLength: 64 },
        target: TARGET,
        dog: DOG,
        closeSessions: { type: 'boolean' },
        force: { type: 'boolean' },
      }, []),
      output: output(DISCONNECT_SHAPE),
      async execute(args, exec) {
        validateArgs({
          type: 'object',
          properties: {
            connectionId: { type: 'string', maxLength: 64 },
            target: TARGET,
            dog: DOG,
            closeSessions: { type: 'boolean' },
            force: { type: 'boolean' },
          },
          additionalProperties: false,
        }, args ?? {})
        const result = await service.disconnect(exec.agent, args ?? {})
        return make(DISCONNECT_SHAPE, {
          connectionId: result.connectionId,
          target: result.target ?? null,
          closed: result.closed === true,
          forced: result.forced === true,
          closedSessions: result.closedSessions ?? [],
        })
      },
    },
  ]
  return tools.map(tool => guardTool(tool, service, options))
}

/**
 * Wrap one tool's execute with the capability-refresh hint policy.
 *
 * The hint is appended to the thrown error's message, which is what the model
 * sees as `Error: <message>`, and marked so a nested wrap cannot add it twice.
 * @param {object} tool - tool definition.
 * @param {object} service - orchestration service.
 * @param {object} options - plugin config for the hint policy.
 * @returns {object} the same tool with a guarded execute.
 */
function guardTool(tool, service, options) {
  return {
    ...tool,
    async execute(args, exec) {
      try {
        return await tool.execute(args, exec)
      } catch (error) {
        if (cfg(options.config, 'probe', 'hintOnError') !== false) {
          const target = args?.target ?? service.defaultTargetId()
          const hint = probeHint(error, { target })
          if (hint && typeof error === 'object' && error !== null) {
            error.message = String(error.message ?? '') + hint
            markHinted(error)
          }
        }
        throw error
      }
    },
  }
}

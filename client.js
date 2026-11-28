/**
 * dsh-acpet Client half: the plugin page's configuration section.
 *
 * The page is a projection of the Host's settings form for this Loader entry,
 * not a second configuration store: `configForms.get('dsh-acpet')` reads the
 * composed entry config and every save goes back through the Host's
 * settings → configuration-editor path into the profile's Cordis patch.
 *
 * Slot: `plugins.row.config`, keyed `dsh-acpet#dsh-acpet` (bundle `dsh-acpet`,
 * row `dsh-acpet`) — the per-row configuration page of the Plugins list.
 */
window.__ModuleLoader__.load({
  id: 'dsh-acpet',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'dsh-acpet.ui'
    const ENTRY_ID = 'dsh-acpet'
    const ROW_KEY = 'dsh-acpet#dsh-acpet'
    const DEPTHS = ['declare', 'shallow', 'full']

    const zh = {
      'title': 'ACP Agent 配置',
      'subtitle': '这里显示 Cordis 条目 dsh-acpet 的组合配置，可在页面上编辑的部分会写回当前 profile 的 cordis.patch.yml（覆盖层）；未修改的字段保持继承，不写覆盖。列表与探测开关保存后立即生效，无需重启插件。',
      'summary': '{count} 个 Agent：{names}',
      'summaryEmpty': '尚未配置 Agent',
      'summaryLoading': '正在读取配置…',
      'listSeparator': '、',
      'agentLabel': 'Agent #{n} · {id}',
      'agentFallback': 'Agent {n}',
      'agentsEmpty': '列表为空，将回退到内置的 omp / opencode 默认定义。',
      'none': '（未设置）',
      'missingOption': '{id}（不在列表中）',
      'noForm': '宿主没有为这一行提供配置表单（该插件行可能未声明 Config）。',
      'loading': '正在读取配置…',
      'unavailable': '当前部署没有为 dsh-acpet 提供可编辑的配置命名空间，请检查插件是否已启用、是否声明了 Config。',
      'readOnly': '当前部署的配置为只读，改动无法保存。',
      'unsaved': '未保存',
      'sectionAgents': 'Agent 列表',
      'sectionAgentsHint': '每个条目对应一个外部 ACP 服务端。command 是裸名或绝对路径；candidates 是按序回退的备选路径，每行一个。清空列表会回退到内置的 omp / opencode 默认定义。',
      'agentsCloseWarning': '修改 command、args、candidates 或 env 会关闭该 Agent 的现有连接，并让在途 prompt 失败；只改显示名不会重连。',
      'addAgent': '添加 Agent',
      'removeAgent': '移除',
      'removeAgentLabel': '移除 {id}',
      'fieldId': 'id',
      'fieldTitle': '显示名',
      'fieldCommand': 'command',
      'fieldArgs': 'args（空格分隔）',
      'fieldCandidates': 'candidates（每行一个）',
      'hintId': '工具与会话里引用该 target 的名字，只允许字母、数字、点、下划线与连字符。',
      'hintArgs': '按空白拆分；含空格的参数请用双引号包住，例如 "--flag value"。',
      'hintCandidates': '按行拆分并去空行；前面的候选启动失败时按序尝试下一个。',
      'sectionDefault': '默认 Agent',
      'defaultHint': '调用方没有指定 target 时使用这一个。',
      'sectionProbe': '能力探测',
      'autoProbe': '启动时自动探测',
      'autoProbeHint': 'DSH 启动后对每个 Agent 串行跑一次浅探测；命中缓存时不启动进程，不消耗模型 token。',
      'autoProbeDepth': '启动探测深度',
      'defaultDepth': 'acp_probe 默认深度',
      'defaultDepthHint': 'Agent 手动调用 acp_probe 且未指定 depth 时使用。',
      'hintOnError': '能力类错误追加刷新建议',
      'hintOnErrorHint': '当探测结论可能过期时，在错误消息末尾强烈建议 Agent 立即手动刷新。',
      'sectionWait': '等待窗口',
      'promptWaitMs': 'prompt 等待（毫秒）',
      'maxPromptWaitMs': '提示窗口上限（毫秒）',
      'waitHint': '阻塞式 acp_prompt 最多等待这么久；窗口关闭后 turn 仍在服务端继续，可轮询或取消。',
      'fileOnlyNote': '传输超时、数据目录、缓存过期、沙箱与终端策略、限额等字段只在 cordis.patch.yml 中修改，本页不提供。',
      'capabilityNote': '可执行性、连接状态与探测结论属于运行期事实，请让 DSH 侧 Agent 用 acp_agents / acp_status 查看。',
      'save': '保存',
      'saving': '保存中…',
      'discard': '放弃更改',
      'restoreDefaults': '载入默认值',
      'restoreDisabled': '当前没有本页管理的覆盖值',
      'defaultsStaged': '默认值已填入草稿，保存后生效。',
      'noChanges': '没有需要保存的改动。',
      'saveRejected': '宿主拒绝了这次保存：取值未通过校验，或配置在页面读取后被修改。你的编辑仍保留；可“放弃更改”重新读取宿主当前值。',
      'saveError': '保存失败：{message}',
      'restoreRejected': '宿主拒绝了这次操作；草稿保持不变。可“放弃更改”重新读取宿主当前值。',
      'saved': '已保存',
      'errorIdRequired': '第 {n} 个 Agent 缺少 id。',
      'errorIdInvalid': 'Agent id “{id}” 只能包含字母、数字、点、下划线与连字符。',
      'errorIdDuplicate': 'Agent id “{id}” 重复。',
      'errorCommandRequired': 'Agent “{id}” 缺少 command。',
      'errorNumber': '“{field}”必须是大于 0 的整数毫秒值。',
      'errorDefaultMissing': '默认 Agent “{id}” 不在列表中；请重新选择或先添加它。',
      'depth.declare': 'declare（只读声明）',
      'depth.shallow': 'shallow（会话内浅探测）',
      'depth.full': 'full（额外 load/resume）',
    }

    const en = {
      'title': 'ACP agent configuration',
      'subtitle': 'These values are the composed configuration of the Cordis entry "dsh-acpet". Editable fields save into the active profile’s cordis.patch.yml (the override layer); untouched fields stay inherited and are not pinned. The agent list and probe switches apply immediately, without restarting the plugin.',
      'summary': '{count} agents: {names}',
      'summaryEmpty': 'No agents configured',
      'summaryLoading': 'Reading configuration…',
      'listSeparator': ', ',
      'agentLabel': 'Agent #{n} · {id}',
      'agentFallback': 'Agent {n}',
      'agentsEmpty': 'The list is empty; the built-in omp / opencode defaults will be used.',
      'none': '(not set)',
      'missingOption': '{id} (not in the list)',
      'noForm': 'The host serves no configuration form for this row (the plugin row may declare no Config).',
      'loading': 'Reading configuration…',
      'unavailable': 'This deployment serves no editable configuration namespace for dsh-acpet. Check that the plugin is enabled and declares Config.',
      'readOnly': 'Configuration is read-only here; changes cannot be saved.',
      'unsaved': 'Unsaved',
      'sectionAgents': 'Agents',
      'sectionAgentsHint': 'Each entry drives one external ACP server. command is a bare name or an absolute path; candidates are ordered fallback paths, one per line. Clearing the list falls back to the built-in omp / opencode defaults.',
      'agentsCloseWarning': 'Changing command, args, candidates or env closes the live connection and fails any prompt in flight; a display-name edit does not reconnect.',
      'addAgent': 'Add agent',
      'removeAgent': 'Remove',
      'removeAgentLabel': 'Remove {id}',
      'fieldId': 'id',
      'fieldTitle': 'Title',
      'fieldCommand': 'command',
      'fieldArgs': 'args (space-separated)',
      'fieldCandidates': 'candidates (one per line)',
      'hintId': 'The target name tools and sessions refer to; letters, digits, dots, underscores and dashes only.',
      'hintArgs': 'Split on whitespace; quote an argument that contains spaces, for example "--flag value".',
      'hintCandidates': 'Split on newlines and blank lines dropped; a failing candidate falls back to the next.',
      'sectionDefault': 'Default agent',
      'defaultHint': 'Used whenever a call names no target.',
      'sectionProbe': 'Capability probing',
      'autoProbe': 'Probe at startup',
      'autoProbeHint': 'After DSH starts, probe every agent once (shallow, sequential). A fresh cache starts no process and spends no model tokens.',
      'autoProbeDepth': 'Startup probe depth',
      'defaultDepth': 'Default acp_probe depth',
      'defaultDepthHint': 'Used when an agent calls acp_probe without naming a depth.',
      'hintOnError': 'Append refresh advice to capability errors',
      'hintOnErrorHint': 'When a probe verdict may be stale, end the error message with a strong recommendation to refresh manually.',
      'sectionWait': 'Wait window',
      'promptWaitMs': 'Prompt wait (ms)',
      'maxPromptWaitMs': 'Wait ceiling (ms)',
      'waitHint': 'A blocking acp_prompt waits at most this long; once the window closes the turn keeps running, so poll or cancel.',
      'fileOnlyNote': 'Transport timeouts, data directory, cache freshness, sandbox and terminal policy, and limits stay in cordis.patch.yml and are not offered here.',
      'capabilityNote': 'Executable availability, connection state and probe verdicts are runtime facts: ask the DSH-side agent to read them with acp_agents / acp_status.',
      'save': 'Save',
      'saving': 'Saving…',
      'discard': 'Discard changes',
      'restoreDefaults': 'Load defaults',
      'restoreDisabled': 'No overrides managed by this page',
      'defaultsStaged': 'Defaults are filled into the draft; save to apply them.',
      'noChanges': 'There are no changes to save.',
      'saveRejected': 'The host rejected this save: values failed validation, or the configuration changed after the page read it. Your edits are kept; use "Discard changes" to re-read the host state.',
      'saveError': 'Save failed: {message}',
      'restoreRejected': 'The host rejected this operation; the draft is unchanged. Use "Discard changes" to re-read the host state.',
      'saved': 'Saved',
      'errorIdRequired': 'Agent #{n} has no id.',
      'errorIdInvalid': 'Agent id "{id}" may only use letters, digits, dots, underscores and dashes.',
      'errorIdDuplicate': 'Agent id "{id}" is duplicated.',
      'errorCommandRequired': 'Agent "{id}" has no command.',
      'errorNumber': '"{field}" must be a positive whole number of milliseconds.',
      'errorDefaultMissing': 'Default agent "{id}" is not in the list; pick another one or add it first.',
      'depth.declare': 'declare (declared only)',
      'depth.shallow': 'shallow (session probes)',
      'depth.full': 'full (also load/resume)',
    }

    const TOKENS = {
      border: '0.5px solid var(--dsw-alias-border-l3)',
      borderStrong: '0.5px solid var(--dsw-alias-border-l4)',
      text: 'var(--dsw-alias-label-primary)',
      textDim: 'var(--dsw-alias-label-secondary)',
      surface: 'var(--dsw-alias-bg-layer-2)',
      surfaceRaised: 'var(--dsw-alias-bg-layer-3)',
      accent: 'var(--dsw-alias-brand-primary)',
      error: 'var(--dsw-alias-state-error-primary)',
      primaryFill: 'var(--dsw-alias-button-primary-fill)',
      primaryText: 'var(--dsw-alias-label-primary-foreground)',
    }

    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: 14, maxWidth: 760, color: TOKENS.text, fontSize: 13, lineHeight: '20px' },
      header: { display: 'flex', flexDirection: 'column', gap: 6 },
      title: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 600 },
      subtitle: { margin: 0, color: TOKENS.textDim, fontSize: 12, lineHeight: '18px' },
      unsaved: { flex: 'none', color: TOKENS.textDim, background: TOKENS.surfaceRaised, border: TOKENS.border, borderRadius: 9, padding: '1px 7px', fontSize: 11, fontWeight: 600 },
      notice: { margin: 0, padding: '8px 10px', borderRadius: 8, background: TOKENS.surface, border: TOKENS.border, color: TOKENS.textDim, fontSize: 12 },
      section: { display: 'flex', flexDirection: 'column', gap: 10, padding: '12px 14px', borderRadius: 12, background: TOKENS.surface, border: TOKENS.border },
      sectionHead: { display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 },
      sectionTitle: { fontSize: 13, fontWeight: 600 },
      sectionHint: { margin: 0, color: TOKENS.textDim, fontSize: 12, lineHeight: '18px' },
      agentCard: { display: 'flex', flexDirection: 'column', gap: 8, padding: 10, borderRadius: 10, background: TOKENS.surfaceRaised, border: TOKENS.border },
      agentHead: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
      agentIndex: { color: TOKENS.textDim, fontSize: 12, fontWeight: 600 },
      grid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 },
      field: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 },
      label: { color: TOKENS.textDim, fontSize: 11, lineHeight: '16px' },
      input: { boxSizing: 'border-box', width: '100%', font: 'inherit', fontSize: 12, lineHeight: '18px', color: TOKENS.text, background: TOKENS.surfaceRaised, border: TOKENS.borderStrong, borderRadius: 8, padding: '6px 8px' },
      inputInvalid: { borderColor: TOKENS.error },
      select: { boxSizing: 'border-box', width: '100%', font: 'inherit', fontSize: 12, color: TOKENS.text, background: TOKENS.surfaceRaised, border: TOKENS.borderStrong, borderRadius: 8, padding: '6px 8px' },
      textarea: { boxSizing: 'border-box', width: '100%', minHeight: 44, resize: 'vertical', font: 'inherit', fontSize: 12, lineHeight: '18px', color: TOKENS.text, background: TOKENS.surfaceRaised, border: TOKENS.borderStrong, borderRadius: 8, padding: '6px 8px' },
      row: { display: 'flex', alignItems: 'center', gap: 12, padding: '8px 0' },
      rowDivider: { borderTop: TOKENS.border },
      rowText: { display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 },
      rowTitle: { fontSize: 12, color: TOKENS.text },
      rowHint: { fontSize: 11, lineHeight: '16px', color: TOKENS.textDim },
      actions: { display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' },
      button: { font: 'inherit', fontSize: 12, lineHeight: '18px', color: TOKENS.text, background: TOKENS.surfaceRaised, border: TOKENS.borderStrong, borderRadius: 8, padding: '5px 12px', cursor: 'pointer' },
      buttonPrimary: { font: 'inherit', fontSize: 12, lineHeight: '18px', fontWeight: 600, color: TOKENS.primaryText, background: TOKENS.primaryFill, border: '1px solid transparent', borderRadius: 8, padding: '5px 14px', cursor: 'pointer' },
      buttonGhost: { font: 'inherit', fontSize: 12, color: TOKENS.textDim, background: 'transparent', border: '1px solid transparent', borderRadius: 8, padding: '4px 8px', cursor: 'pointer' },
      failed: { margin: 0, color: TOKENS.error, fontSize: 12, lineHeight: '18px', flex: 1, minWidth: 200 },
      fieldError: { margin: 0, color: TOKENS.error, fontSize: 11, lineHeight: '16px' },
      note: { margin: 0, color: TOKENS.textDim, fontSize: 11, lineHeight: '16px' },
      summary: { color: TOKENS.textDim, fontSize: 12 },
    }

    function withStyle(...parts) {
      return Object.assign({}, ...parts.filter(Boolean))
    }

    function isPlainObject(value) {
      return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    }

    /** Split an args string on whitespace, honouring single and double quotes. */
    function splitArgs(text) {
      const out = []
      let current = ''
      let quote = null
      for (const char of String(text ?? '')) {
        if (quote !== null) {
          if (char === quote) quote = null
          else current += char
        } else if (char === '"' || char === "'") quote = char
        else if (/\s/.test(char)) {
          if (current) { out.push(current); current = '' }
        } else current += char
      }
      if (current) out.push(current)
      return out
    }

    /** Quote an argument only when it cannot survive a whitespace split. */
    function formatArg(value) {
      const text = String(value)
      return /\s/.test(text) ? '"' + text.replace(/"/g, "'") + '"' : text
    }

    function splitLines(text) {
      return String(text ?? '').split(/\r?\n|\r/).map(value => value.trim()).filter(Boolean)
    }

    function cloneJson(value) {
      if (value === undefined) return undefined
      try { return JSON.parse(JSON.stringify(value)) } catch { return value }
    }

    const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)

    let uidCounter = 0
    const nextUid = () => 'agent-' + (uidCounter += 1)

    /** Form values → editable draft; text fields remember whether the user touched them. */
    function toDraft(value) {
      const targets = Array.isArray(value?.targets) ? value.targets : []
      return {
        targets: targets.map(target => ({
          uid: nextUid(),
          id: String(target?.id ?? ''),
          title: String(target?.title ?? ''),
          command: String(target?.command ?? ''),
          args: Array.isArray(target?.args) ? target.args.map(String) : [],
          argsText: (Array.isArray(target?.args) ? target.args : []).map(formatArg).join(' '),
          argsEdited: false,
          candidates: Array.isArray(target?.candidates) ? target.candidates.map(String) : [],
          candidatesText: (Array.isArray(target?.candidates) ? target.candidates : []).join('\n'),
          candidatesEdited: false,
          env: isPlainObject(target?.env) ? cloneJson(target.env) : {},
          touched: {},
        })),
        defaultTarget: String(value?.defaultTarget ?? ''),
        promptWaitMs: String(value?.promptWaitMs ?? 120000),
        maxPromptWaitMs: String(value?.maxPromptWaitMs ?? 1800000),
        autoProbe: value?.probe?.autoProbe !== false,
        autoProbeDepth: String(value?.probe?.autoProbeDepth ?? 'shallow'),
        defaultDepth: String(value?.probe?.defaultDepth ?? 'shallow'),
        hintOnError: value?.probe?.hintOnError !== false,
      }
    }

    /** Build the target array a save would write. */
    function buildTargets(draft) {
      return draft.targets.map(target => ({
        id: target.id.trim(),
        title: target.title.trim() || undefined,
        command: target.command.trim(),
        args: target.argsEdited ? splitArgs(target.argsText) : target.args.map(String),
        candidates: target.candidatesEdited ? splitLines(target.candidatesText) : target.candidates.map(String),
        env: cloneJson(target.env),
      }))
    }

    /**
     * Emit only the paths whose draft value differs from the Host value, so a
     * save never pins a field the user did not change into the profile layer.
     */
    function patchOps(draft, value) {
      const ops = []
      if (!value) return ops
      if (!same(buildTargets(draft), value.targets ?? [])) ops.push({ op: 'set', path: ['targets'], value: buildTargets(draft) })
      if (String(draft.defaultTarget.trim()) !== String(value.defaultTarget ?? '')) ops.push({ op: 'set', path: ['defaultTarget'], value: draft.defaultTarget.trim() })
      const promptWait = Number(draft.promptWaitMs)
      if (promptWait !== value.promptWaitMs) ops.push({ op: 'set', path: ['promptWaitMs'], value: promptWait })
      const ceiling = Number(draft.maxPromptWaitMs)
      if (ceiling !== value.maxPromptWaitMs) ops.push({ op: 'set', path: ['maxPromptWaitMs'], value: ceiling })
      if (draft.autoProbe !== (value.probe?.autoProbe !== false)) ops.push({ op: 'set', path: ['probe', 'autoProbe'], value: draft.autoProbe })
      if (draft.autoProbeDepth !== value.probe?.autoProbeDepth) ops.push({ op: 'set', path: ['probe', 'autoProbeDepth'], value: draft.autoProbeDepth })
      if (draft.defaultDepth !== value.probe?.defaultDepth) ops.push({ op: 'set', path: ['probe', 'defaultDepth'], value: draft.defaultDepth })
      if (draft.hintOnError !== (value.probe?.hintOnError !== false)) ops.push({ op: 'set', path: ['probe', 'hintOnError'], value: draft.hintOnError })
      return ops
    }

    /** Client-side validation; the host validates the whole Config again. */
    function validate(draft, t) {
      const rows = draft.targets.map(() => ({}))
      const problems = []
      const seen = new Set()
      draft.targets.forEach((target, index) => {
        const id = target.id.trim()
        if (!id) { rows[index].id = t('errorIdRequired', { n: index + 1 }); problems.push(rows[index].id) }
        else if (!/^[A-Za-z0-9._-]+$/.test(id)) { rows[index].id = t('errorIdInvalid', { id }); problems.push(rows[index].id) }
        else if (seen.has(id)) { rows[index].id = t('errorIdDuplicate', { id }); problems.push(rows[index].id) }
        seen.add(id)
        if (!target.command.trim()) { rows[index].command = t('errorCommandRequired', { id: id || '#' + (index + 1) }); problems.push(rows[index].command) }
      })
      for (const [field, value] of [['promptWaitMs', draft.promptWaitMs], ['maxPromptWaitMs', draft.maxPromptWaitMs]]) {
        const number = Number(value)
        if (!Number.isFinite(number) || number <= 0 || !Number.isInteger(number)) problems.push(t('errorNumber', { field: t(field) }))
      }
      const wanted = draft.defaultTarget.trim()
      if (wanted && !draft.targets.some(target => target.id.trim() === wanted)) problems.push(t('errorDefaultMissing', { id: wanted }))
      return { rows, problems }
    }

    /**
     * Read a config form in either shape the host may hand us.
     *
     * A row page is given `{ state, mutate }` — a snapshot for that render. Our
     * own registration passes the `configForms` controller instead, which owns
     * `getSnapshot`/`subscribe`/`mutate`. Reading only one shape is how the page
     * ends up "configured but empty", so both are accepted here.
     */
    function useConfigForm(form) {
      const external = Boolean(form) && typeof form.getSnapshot === 'function'
      const subscribe = React.useCallback(
        listener => (external ? form.subscribe(listener) : () => {}),
        [form, external],
      )
      const getSnapshot = React.useCallback(() => {
        if (!form) return null
        if (typeof form.getSnapshot === 'function') return form.getSnapshot()
        return form.state ?? null
      }, [form])
      return React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    /** Force one re-render after a write the owner has not echoed back yet. */
    function useTick() {
      const [tick, setTick] = React.useState(0)
      return [tick, () => setTick(value => value + 1)]
    }

    /** A switch drawn locally in host tokens; no client package is imported. */
    function Switch({ checked, disabled, label, onChange }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true,
        'aria-label': label,
        disabled: disabled === true,
        onClick: () => onChange(checked !== true),
        style: {
          flex: 'none',
          width: 36,
          height: 20,
          borderRadius: 999,
          border: TOKENS.borderStrong,
          background: checked === true ? TOKENS.accent : TOKENS.surfaceRaised,
          position: 'relative',
          padding: 0,
          cursor: disabled === true ? 'default' : 'pointer',
          opacity: disabled === true ? 0.6 : 1,
        },
      }, h('span', {
        style: {
          position: 'absolute',
          top: 2,
          left: checked === true ? 18 : 2,
          width: 14,
          height: 14,
          borderRadius: 999,
          background: 'var(--dsw-alias-bg-layer-1)',
          transition: 'left .12s ease',
        },
      }))
    }

    function Field({ label, hint, error, children }) {
      return h('label', { style: styles.field },
        h('span', { style: styles.label }, label),
        children,
        error ? h('span', { style: styles.fieldError, role: 'alert' }, error) : hint ? h('span', { style: styles.label }, hint) : null)
    }

    function ToggleRow({ title, hint, checked, disabled, onChange, last }) {
      return h('div', { style: last ? styles.row : withStyle(styles.row, styles.rowDivider) },
        h('div', { style: styles.rowText },
          h('span', { style: styles.rowTitle }, title),
          h('span', { style: styles.rowHint }, hint)),
        h(Switch, { checked, disabled, label: title, onChange }))
    }

    function AgentCard({ target, index, disabled, t, errors, showErrors, onChange, onRemove }) {
      const label = target.id.trim() || t('agentFallback', { n: index + 1 })
      const idError = showErrors && target.touched.id ? errors.id : null
      const commandError = showErrors && target.touched.command ? errors.command : null
      return h('div', { style: styles.agentCard, 'data-agent-id': target.uid },
        h('div', { style: styles.agentHead },
          h('span', { style: styles.agentIndex }, t('agentLabel', { n: index + 1, id: label })),
          h('button', {
            type: 'button',
            style: styles.buttonGhost,
            disabled,
            'aria-label': t('removeAgentLabel', { id: label }),
            onClick: () => onRemove(index),
          }, t('removeAgent'))),
        h('div', { style: styles.grid2 },
          h(Field, { label: t('fieldId'), hint: t('hintId'), error: idError },
            h('input', {
              style: idError ? withStyle(styles.input, styles.inputInvalid) : styles.input,
              type: 'text',
              value: target.id,
              disabled,
              spellCheck: false,
              autoComplete: 'off',
              placeholder: 'omp',
              'aria-invalid': idError ? true : undefined,
              onChange: event => onChange(index, { id: event.target.value }),
            })),
          h(Field, { label: t('fieldTitle') },
            h('input', {
              style: styles.input,
              type: 'text',
              value: target.title,
              disabled,
              onChange: event => onChange(index, { title: event.target.value }),
            }))),
        h(Field, { label: t('fieldCommand'), error: commandError },
          h('input', {
            style: commandError ? withStyle(styles.input, styles.inputInvalid) : styles.input,
            type: 'text',
            value: target.command,
            disabled,
            spellCheck: false,
            autoComplete: 'off',
            placeholder: 'omp',
            'aria-invalid': commandError ? true : undefined,
            onChange: event => onChange(index, { command: event.target.value }),
          })),
        h('div', { style: styles.grid2 },
          h(Field, { label: t('fieldArgs'), hint: t('hintArgs') },
            h('input', {
              style: styles.input,
              type: 'text',
              value: target.argsText,
              disabled,
              spellCheck: false,
              onChange: event => onChange(index, { argsText: event.target.value, argsEdited: true }),
            })),
          h(Field, { label: t('fieldCandidates'), hint: t('hintCandidates') },
            h('textarea', {
              style: styles.textarea,
              value: target.candidatesText,
              disabled,
              spellCheck: false,
              onChange: event => onChange(index, { candidatesText: event.target.value, candidatesEdited: true }),
            })))
      )
    }

    function Page(props) {
      const form = props.configForm
      const t = props.t
      const snapshot = useConfigForm(form)
      const mutate = React.useCallback((ops, revision) => form.mutate(ops, revision), [form])
      const value = snapshot ? snapshot.value : undefined
      const writable = !snapshot || snapshot.writable !== false
      const [draft, setDraft] = React.useState(() => toDraft(value))
      const [dirty, setDirty] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [failed, setFailed] = React.useState(null)
      const [attempted, setAttempted] = React.useState(false)
      const [savedTick, setSavedTick] = React.useState(0)
      const [, bump] = useTick()

      // Adopt host values when the entry's revision moves and the user has no
      // pending edits. Gating on the revision (not on every render) keeps a
      // just-saved draft on screen until the Host echoes the new values back.
      const adoptedRevision = React.useRef(null)
      React.useEffect(() => {
        if (snapshot === null) return
        if (adoptedRevision.current === snapshot.revision) return
        adoptedRevision.current = snapshot.revision
        if (dirty || snapshot.value === undefined) return
        setDraft(toDraft(snapshot.value))
      }, [snapshot, dirty])

      const disabled = !writable || saving || snapshot?.status !== 'ready'
      const validation = validate(draft, t)
      const ops = patchOps(draft, value)
      const canSave = dirty && ops.length > 0 && validation.problems.length === 0 && !disabled
      const hasOverrides = isPlainObject(snapshot?.user) && Object.keys(snapshot.user).length > 0

      const edit = patch => {
        setDraft(previous => Object.assign({}, previous, patch))
        setDirty(true)
        setFailed(null)
      }

      const editTarget = (index, patch) => {
        setDraft(previous => {
          const targets = previous.targets.slice()
          const touched = Object.assign({}, targets[index].touched)
          for (const key of Object.keys(patch)) touched[key] = true
          targets[index] = Object.assign({}, targets[index], patch, { touched })
          return Object.assign({}, previous, { targets })
        })
        setDirty(true)
        setFailed(null)
      }

      const addTarget = () => {
        setDraft(previous => Object.assign({}, previous, {
          targets: previous.targets.concat([{
            uid: nextUid(), id: '', title: '', command: '',
            args: [], argsText: '', argsEdited: false,
            candidates: [], candidatesText: '', candidatesEdited: false,
            env: {}, touched: {},
          }]),
        }))
        setDirty(true)
        setFailed(null)
      }

      const removeTarget = index => {
        setDraft(previous => {
          const removed = previous.targets[index]
          const targets = previous.targets.filter((_target, position) => position !== index)
          const defaultTarget = removed && removed.id.trim() === previous.defaultTarget.trim()
            ? (targets[0]?.id.trim() ?? '')
            : previous.defaultTarget
          return Object.assign({}, previous, { targets, defaultTarget })
        })
        setDirty(true)
        setFailed(null)
      }

      const save = async () => {
        setAttempted(true)
        if (!canSave) return
        setSaving(true)
        setFailed(null)
        try {
          const accepted = await mutate(ops, snapshot.revision)
          if (accepted) {
            setDirty(false)
            setAttempted(false)
            setSavedTick(Date.now())
            bump()
          } else {
            setFailed(t('saveRejected'))
          }
        } catch (error) {
          setFailed(t('saveError', { message: String(error && error.message ? error.message : error) }))
        } finally {
          setSaving(false)
        }
      }

      const discard = () => {
        if (value === undefined) return
        setDraft(toDraft(value))
        setDirty(false)
        setAttempted(false)
        setFailed(null)
      }

      const restoreDefaults = () => {
        setDraft(toDraft(snapshot?.base ?? {}))
        setDirty(true)
        setAttempted(false)
        setFailed(null)
      }

      if (snapshot === null) {
        return h('div', { style: styles.root }, h('p', { style: styles.notice }, t('noForm')))
      }
      if (snapshot.status === 'loading') {
        return h('div', { style: styles.root }, h('p', { style: styles.notice }, t('loading')))
      }
      if (snapshot.status === 'unavailable' || value === undefined) {
        return h('div', { style: styles.root }, h('p', { style: styles.notice }, t('unavailable')))
      }

      const defaultIds = draft.targets.map(target => target.id.trim()).filter(Boolean)
      const defaultValue = draft.defaultTarget.trim()
      const showRowErrors = attempted
      const status = failed
        ? failed
        : validation.problems.length > 0 && (attempted || dirty)
          ? validation.problems[0]
          : dirty
            ? ops.length === 0 ? t('noChanges') : null
            : savedTick > 0
              ? t('saved')
              : null

      // Build the body as an array and spread it once: a deep argument list is
      // easy to mis-close, and a misplaced paren there silently turns the page
      // into its last child.
      const pageBody = [
        h('div', { style: styles.header },
          h('div', { style: styles.title },
            t('title'),
            dirty ? h('span', { style: styles.unsaved }, t('unsaved')) : null),
          h('p', { style: styles.subtitle }, t('subtitle'))),

        writable ? null : h('p', { style: styles.notice }, t('readOnly')),

        h('section', { style: styles.section, 'data-dsh-acpet-section': 'agents' },
          h('div', { style: styles.sectionHead },
            h('span', { style: styles.sectionTitle }, t('sectionAgents')),
            h('button', {
              type: 'button',
              style: styles.button,
              disabled,
              onClick: addTarget,
            }, t('addAgent'))),
          h('p', { style: styles.sectionHint }, t('sectionAgentsHint')),
          h('p', { style: styles.note }, t('agentsCloseWarning')),
          draft.targets.length === 0
            ? h('p', { style: styles.note }, t('agentsEmpty'))
            : draft.targets.map((target, index) => h(AgentCard, {
              key: target.uid,
              target,
              index,
              disabled,
              t,
              errors: validation.rows[index] ?? {},
              showErrors: showRowErrors,
              onChange: editTarget,
              onRemove: removeTarget,
            })),
          h('p', { style: styles.note }, t('capabilityNote'))),

        h('section', { style: styles.section, 'data-dsh-acpet-section': 'default' },
          h('div', { style: styles.sectionHead },
            h('span', { style: styles.sectionTitle }, t('sectionDefault'))),
          h('p', { style: styles.sectionHint }, t('defaultHint')),
          h('select', {
            style: styles.select,
            value: defaultValue,
            disabled,
            onChange: event => edit({ defaultTarget: event.target.value }),
          },
            h('option', { value: '' }, t('none')),
            defaultIds.map(id => h('option', { key: id, value: id }, id)),
            defaultValue && !defaultIds.includes(defaultValue)
              ? h('option', { key: 'missing', value: defaultValue }, t('missingOption', { id: defaultValue }))
              : null)),

        h('section', { style: styles.section, 'data-dsh-acpet-section': 'probe' },
          h('div', { style: styles.sectionHead },
            h('span', { style: styles.sectionTitle }, t('sectionProbe'))),
          h(ToggleRow, {
            title: t('autoProbe'),
            hint: t('autoProbeHint'),
            checked: draft.autoProbe,
            disabled,
            onChange: next => edit({ autoProbe: next }),
          }),
          h('div', { style: withStyle(styles.grid2, styles.rowDivider, { paddingTop: 10 }) },
            h(Field, { label: t('autoProbeDepth') },
              h('select', {
                style: styles.select,
                value: draft.autoProbeDepth,
                disabled,
                onChange: event => edit({ autoProbeDepth: event.target.value }),
              }, DEPTHS.map(depth => h('option', { key: depth, value: depth }, t('depth.' + depth))))),
            h(Field, { label: t('defaultDepth'), hint: t('defaultDepthHint') },
              h('select', {
                style: styles.select,
                value: draft.defaultDepth,
                disabled,
                onChange: event => edit({ defaultDepth: event.target.value }),
              }, DEPTHS.map(depth => h('option', { key: depth, value: depth }, t('depth.' + depth))))),
          ),
          h(ToggleRow, {
            title: t('hintOnError'),
            hint: t('hintOnErrorHint'),
            checked: draft.hintOnError,
            disabled,
            onChange: next => edit({ hintOnError: next }),
            last: true,
          })),

        h('section', { style: styles.section, 'data-dsh-acpet-section': 'wait' },
          h('div', { style: styles.sectionHead },
            h('span', { style: styles.sectionTitle }, t('sectionWait'))),
          h('p', { style: styles.sectionHint }, t('waitHint')),
          h('div', { style: styles.grid2 },
            h(Field, { label: t('promptWaitMs') },
              h('input', {
                style: styles.input,
                type: 'number',
                min: 1,
                step: 1,
                inputMode: 'numeric',
                value: draft.promptWaitMs,
                disabled,
                onChange: event => edit({ promptWaitMs: event.target.value }),
              })),
            h(Field, { label: t('maxPromptWaitMs') },
              h('input', {
                style: styles.input,
                type: 'number',
                min: 1,
                step: 1,
                inputMode: 'numeric',
                value: draft.maxPromptWaitMs,
                disabled,
                onChange: event => edit({ maxPromptWaitMs: event.target.value }),
              })))),
        h('p', { style: styles.note }, t('fileOnlyNote')),

        h('div', { style: styles.actions },
          status ? h('p', { style: failed ? styles.failed : styles.note, role: 'status' }, status) : null,
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: !dirty || disabled,
            onClick: discard,
          }, t('discard')),
          h('button', {
            type: 'button',
            style: styles.button,
            disabled: !writable || saving || !hasOverrides,
            title: hasOverrides ? undefined : t('restoreDisabled'),
            onClick: restoreDefaults,
          }, t('restoreDefaults')),
          h('button', {
            type: 'button',
            style: styles.buttonPrimary,
            disabled: !canSave,
            onClick: save,
          }, saving ? t('saving') : t('save'))),
      ]
      return h('div', { style: styles.root }, ...pageBody)
    }

    function Summary(props) {
      const form = props.configForm
      const t = props.t
      const snapshot = useConfigForm(form)
      const value = snapshot ? snapshot.value : undefined
      if (!value) return h('span', { style: styles.summary }, t('summaryLoading'))
      const targets = Array.isArray(value.targets) ? value.targets : []
      if (targets.length === 0) return h('span', { style: styles.summary }, t('summaryEmpty'))
      const names = targets.map(target => String(target?.id ?? '')).filter(Boolean).join(t('listSeparator'))
      return h('span', { style: styles.summary }, t('summary', { count: targets.length, names }))
    }

    function Entry(props) {
      return props.view === 'summary' ? h(Summary, props) : h(Page, props)
    }

    // ---------------------------------------------------------------- board --
    // The right-sidebar monitor. Read-only by design: start/stop belong to the
    // model, so this surface only shows what the pack reports.

    const BOARD_TAB_ID = 'dsh-acpet-kennel'
    const BOARD_PATH = 'acpet/kennel'
    const BOARD_PATH_HEEL = '/acpet/kennel/heel'
    const COLUMNS = ['name', 'target', 'state', 'walker', 'owner', 'cwd', 'probe', 'turn']
    const BOARD_NS = 'dsh-acpet.board'

    const boardZh = {
      'tab': '犬舍',
      'title': '犬舍',
      'guide': '看模型的犬群',
      'empty': '犬舍里还没有狗。让模型用 acp_kennel start 养一只。',
      'adoptable': '可认领（{count}）',
      'disabled': 'Kennel 未启用。在「插件」里启用 dsh-acpet-kennel 这一行即可。',
      'noSession': '还没有选中的会话，犬舍按会话划分可见域。',
      'stale': '数据已过期 {seconds}s',
      'connecting': '正在连接…',
      'col.name': '名字',
      'col.target': 'target',
      'col.state': '状态',
      'col.walker': 'walker',
      'col.owner': '主人',
      'col.cwd': '工作目录',
      'col.probe': '探测',
      'col.turn': '在途',
      'walker.none': '—',
      'walker.starting': '启动中',
      'walker.walking': '遛狗中',
      'walker.idle': '等待',
      'walker.settled': '已结束',
      'walker.finished': '已完成',
      'walker.failed': '失败',
      'walker.abandoned': '已放弃',
      'walker.disabled': 'Walker 不可用',
      'heel.on': '随行：开',
      'heel.off': '随行：关',
      'heel.hint': 'Heel 模式：这只会话派生的狗必须有 walker 随行',
      'state.running': '运行中',
      'state.stopped': '已停止',
      'state.dead_session': '会话失效',
    }
    const boardEn = {
      'tab': 'Kennel',
      'title': 'Kennel',
      'guide': 'The model’s pack',
      'empty': 'No dogs yet. Ask the model to run acp_kennel start.',
      'adoptable': 'Adoptable ({count})',
      'disabled': 'Kennel is not enabled. Turn on the dsh-acpet-kennel row under Plugins.',
      'noSession': 'No session selected; the kennel splits visibility per session.',
      'stale': 'Stale by {seconds}s',
      'connecting': 'Connecting…',
      'col.name': 'Name',
      'col.target': 'target',
      'col.state': 'State',
      'col.walker': 'walker',
      'col.owner': 'Owner',
      'col.cwd': 'Working dir',
      'col.probe': 'Probe',
      'col.turn': 'Turn',
      'walker.none': '—',
      'walker.starting': 'starting',
      'walker.walking': 'walking',
      'walker.idle': 'idle',
      'walker.settled': 'settled',
      'walker.finished': 'finished',
      'walker.failed': 'failed',
      'walker.abandoned': 'abandoned',
      'walker.disabled': 'walker unavailable',
      'heel.on': 'heel: on',
      'heel.off': 'heel: off',
      'heel.hint': 'Heel mode: dogs this session spawns must have a walker alongside',
      'state.running': 'running',
      'state.stopped': 'stopped',
      'state.dead_session': 'dead session',
    }

    const boardStyles = {
      root: { display: 'flex', flexDirection: 'column', gap: 8, padding: 10, color: TOKENS.text, fontSize: 12, lineHeight: '18px' },
      head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
      title: { fontSize: 13, fontWeight: 600 },
      badge: { fontSize: 11, color: TOKENS.textDim, background: TOKENS.surfaceRaised, border: TOKENS.border, borderRadius: 9, padding: '0 6px' },
      table: { width: '100%', borderCollapse: 'collapse' },
      th: { textAlign: 'left', color: TOKENS.textDim, fontWeight: 600, fontSize: 11, padding: '2px 6px', borderBottom: TOKENS.border },
      td: { padding: '3px 6px', borderBottom: TOKENS.border, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 160 },
      dim: { color: TOKENS.textDim },
      notice: { margin: 0, color: TOKENS.textDim, fontSize: 12 },
      toggle: { font: 'inherit', fontSize: 12, color: TOKENS.textDim, background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left' },
      error: { margin: 0, color: TOKENS.error, fontSize: 12 },
    }

    /** Pick the session this panel reports for: the scoped one, else the newest. */
    function useBoardSession(ctx, props) {
      const [id, setId] = React.useState(() => props.sessionId ?? props.session?.id ?? null)
      React.useEffect(() => {
        const scoped = props.sessionId ?? props.session?.id
        if (scoped) { setId(scoped); return undefined }
        const source = ctx.get?.('sessions')?.list
        if (!source) return undefined
        const sync = () => {
          const state = typeof source.getSnapshot === 'function' ? source.getSnapshot() : {}
          const ids = Array.isArray(state?.ids) ? state.ids : []
          let best = null
          for (const entry of ids) {
            const updatedAt = state?.byId?.[entry]?.updatedAt ?? 0
            if (!best || updatedAt > best.updatedAt) best = { id: entry, updatedAt }
          }
          setId(best ? best.id : null)
        }
        sync()
        const dispose = typeof source.subscribe === 'function' ? source.subscribe(sync) : undefined
        return () => { if (typeof dispose === 'function') dispose() }
      }, [ctx, props.sessionId, props.session])
      return id
    }

    /** Ticket + SSE with exponential backoff and an honest staleness clock. */
    function useKennelStream(sessionId) {
      const [state, setState] = React.useState({ phase: 'idle', snapshot: null, staleAt: null, error: null })
      React.useEffect(() => {
        if (!sessionId) { setState({ phase: 'idle', snapshot: null, staleAt: null, error: null }); return undefined }
        let disposed = false
        let source = null
        let timer = null
        let attempt = 0
        const backoff = () => Math.min(15000, 1000 * Math.pow(2, attempt))
        const close = () => { try { source?.close() } catch { /* already closed */ } source = null }
        const schedule = () => {
          if (disposed) return
          const delay = backoff()
          attempt += 1
          timer = setTimeout(() => { timer = null; void connect() }, delay)
          timer.unref?.()
        }
        const connect = async () => {
          if (disposed) return
          try {
            setState(previous => ({ ...previous, phase: previous.snapshot ? 'live' : 'connecting' }))
            const response = await fetch(BOARD_PATH + '/ticket?session=' + encodeURIComponent(sessionId), { headers: { accept: 'application/json' } })
            if (response.status === 404) {
              setState({ phase: 'disabled', snapshot: null, staleAt: null, error: null })
              return
            }
            if (!response.ok) throw new Error('ticket ' + response.status)
            const issued = await response.json()
            if (disposed) return
            close()
            source = new EventSource(BOARD_PATH + '/stream?session=' + encodeURIComponent(sessionId) + '&ticket=' + encodeURIComponent(issued.ticket))
            source.addEventListener('message', event => {
              try {
                const payload = JSON.parse(event.data)
                const snapshot = payload.payload ?? payload
                attempt = 0
                setState({ phase: 'live', snapshot, staleAt: null, error: null })
              } catch { /* a malformed frame is ignored; the next one resyncs */ }
            })
            source.addEventListener('error', () => {
              close()
              if (disposed) return
              setState(previous => ({ ...previous, phase: previous.snapshot ? 'stale' : 'connecting', staleAt: Date.now() }))
              schedule()
            })
          } catch (error) {
            if (disposed) return
            setState(previous => ({ ...previous, phase: previous.snapshot ? 'stale' : 'error', error: String(error?.message ?? error) }))
            schedule()
          }
        }
        void connect()
        return () => {
          disposed = true
          close()
          if (timer) clearTimeout(timer)
        }
      }, [sessionId])
      return state
    }

    function BoardRow({ dog, t }) {
      const probe = dog.lastProbe ? [dog.lastProbe.version, dog.lastProbe.quirks ? 'q' + dog.lastProbe.quirks : null].filter(Boolean).join(' · ') : '—'
      const walker = dog.walker ?? null
      const mark = walker?.verdict ? (walker.verdict.ok ? ' ✓' : ' ✗') : ''
      const walkerCell = walker === null
        ? t('walker.none')
        : t('walker.' + walker.state) + (walker.forced ? ' · F' : '') + mark
      return h('tr', null,
        h('td', { style: boardStyles.td }, dog.name),
        h('td', { style: boardStyles.td }, dog.target),
        h('td', { style: boardStyles.td }, t('state.' + dog.state)),
        h('td', { style: withStyle(boardStyles.td, boardStyles.dim), title: walker?.objective ?? '' }, walkerCell),
        h('td', { style: boardStyles.td }, String(dog.ownerSessionId ?? '').slice(-6)),
        h('td', { style: withStyle(boardStyles.td, boardStyles.dim), title: dog.cwd }, dog.cwd),
        h('td', { style: withStyle(boardStyles.td, boardStyles.dim) }, probe),
        h('td', { style: withStyle(boardStyles.td, boardStyles.dim) }, dog.turns ? String(dog.turns) : '—'))
    }

    function KennelBoard(props) {
      const ctx = props.ctx
      const t = props.t
      const sessionId = useBoardSession(ctx, props)
      const stream = useKennelStream(sessionId)
      const [open, setOpen] = React.useState(false)
      const snapshot = stream.snapshot
      const own = snapshot?.own ?? []
      const adoptable = snapshot?.adoptable ?? []
      const staleSeconds = stream.staleAt ? Math.max(0, Math.round((Date.now() - stream.staleAt) / 1000)) : 0
      const head = h('div', { style: boardStyles.head },
        h('span', { style: boardStyles.title }, t('title')),
        h('span', null,
          stream.phase === 'disabled' ? h('span', { style: boardStyles.badge }, t('disabled')) : null,
          stream.phase === 'stale' ? h('span', { style: boardStyles.badge }, t('stale', { seconds: staleSeconds })) : null,
          stream.phase === 'connecting' ? h('span', { style: boardStyles.badge }, t('connecting')) : null,
          snapshot?.heel === null || snapshot?.heel === undefined ? null : h('button', {
            type: 'button',
            style: boardStyles.toggle,
            title: t('heel.hint'),
            onClick: () => {
              const next = snapshot.heel !== true
              void fetch(BOARD_PATH_HEEL, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ sessionId, enabled: next }),
              }).catch(() => {})
            },
          }, snapshot.heel === true ? t('heel.on') : t('heel.off'))))
      if (!sessionId) return h('div', { style: boardStyles.root }, head, h('p', { style: boardStyles.notice }, t('noSession')))
      if (stream.phase === 'disabled') return h('div', { style: boardStyles.root }, head, h('p', { style: boardStyles.notice }, t('disabled')))
      if (stream.phase === 'error') return h('div', { style: boardStyles.root }, head, h('p', { style: boardStyles.error }, stream.error ?? 'stream error'))
      if (own.length === 0 && adoptable.length === 0) {
        return h('div', { style: boardStyles.root }, head, h('p', { style: boardStyles.notice }, t('empty')))
      }
      const table = h('table', { style: boardStyles.table },
        h('thead', null, h('tr', null, COLUMNS.map(column => h('th', { key: column, style: boardStyles.th }, t('col.' + column))))),
        h('tbody', null, own.map(dog => h(BoardRow, { key: dog.name, dog, t }))))
      const adoptToggle = adoptable.length > 0
        ? h('button', { type: 'button', style: boardStyles.toggle, onClick: () => setOpen(value => !value) },
          t('adoptable', { count: adoptable.length }))
        : null
      const adoptRows = adoptable.length > 0 && open
        ? h('table', { style: boardStyles.table },
          h('tbody', null, adoptable.map(dog => h(BoardRow, { key: dog.name, dog, t }))))
        : null
      return h('div', { style: boardStyles.root }, head, table, adoptToggle, adoptRows)
    }

    function BoardTitle(props) {
      const t = props.t
      return h('span', null, t('title'))
    }

    // ------------------------------------------------------ heel menu switch --
    // Same slot, same primitives and the same row shape as the shipped
    // "Enable agent teamwork" switch in the model / reasoning menu.

    const HEEL_NS = 'dsh-acpet.heel'
    const heelZh = {
      'mode.label': '启用随行（Heel）',
      'mode.infoLabel': '关于随行（Heel）',
      'mode.description': '本会话派生的狗必须由 Walker 随行：由它推着狗干活、按规则干预，并在越界时叫停。会增加一份子代理的 token 开销。',
      'mode.failed': '无法确认随行开关已保存，请重试：{message}',
    }
    const heelEn = {
      'mode.label': 'Enable heel',
      'mode.infoLabel': 'About heel',
      'mode.description': 'Dogs spawned by this session must have a Walker alongside: it drives the dog, intervenes on the rules, and stops it when it goes out of scope. Costs one extra subagent per dog.',
      'mode.failed': 'Could not confirm the heel switch was saved. Try again: {message}',
    }

    const HEEL_PATH = '/acpet/kennel/heel'

    const heelStyles = {
      row: {
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16,
        minHeight: 34, padding: '0 8px', borderRadius: 'var(--dsw-radius-md)',
        color: 'var(--dsw-alias-label-primary)', fontSize: 13, lineHeight: '20px', position: 'relative',
      },
      label: { display: 'inline-flex', alignItems: 'center', gap: 4, minWidth: 0 },
      infoButton: { width: 20, height: 20, padding: 0, color: 'var(--dsw-alias-label-caption)', flex: 'none', zIndex: 1 },
    }

    async function readHeel(sessionId) {
      const response = await fetch(HEEL_PATH + '?session=' + encodeURIComponent(sessionId), { credentials: 'same-origin' })
      if (!response.ok) throw new Error('heel state unavailable (' + response.status + ')')
      const body = await response.json()
      return body.heel === true
    }

    async function writeHeel(sessionId, enabled) {
      const response = await fetch(HEEL_PATH, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId, enabled }),
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? 'heel state not saved (' + response.status + ')')
      return body.heel === true
    }

    /** A minimal switch that keeps the shape of the shipped one when primitives are absent. */
    function FallbackSwitch({ checked, disabled, label, onChange }) {
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': checked === true,
        'aria-label': label,
        disabled,
        onClick: () => onChange(!checked),
        style: {
          width: 32, height: 18, borderRadius: 9, flex: 'none', cursor: disabled ? 'not-allowed' : 'pointer',
          border: 'none', padding: 2, display: 'inline-flex', alignItems: 'center',
          justifyContent: checked ? 'flex-end' : 'flex-start',
          background: checked ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-interactive-bg-hover)',
          opacity: disabled ? 0.5 : 1,
        },
      }, h('span', {
        style: { width: 14, height: 14, borderRadius: 7, background: '#fff', display: 'block' },
      }))
    }

    function HeelToggle(props) {
      const t = props.t
      const sessionId = props.sessionId
      const addressedChild = props.useSession?.(snapshot => snapshot?.subagent !== null && snapshot?.subagent !== undefined) ?? false
      const listedChild = props.useSessions?.(state => state?.byId?.[sessionId]?.origin === 'subagent') ?? false
      const [heel, setHeel] = React.useState(null)
      const [pending, setPending] = React.useState(false)
      React.useEffect(() => {
        let alive = true
        if (!sessionId) return () => { alive = false }
        readHeel(sessionId).then(value => { if (alive) setHeel(value) }, () => { if (alive) setHeel(null) })
        return () => { alive = false }
      }, [sessionId])
      if (addressedChild || listedChild) return null
      if (heel === null) return null
      const select = enabled => {
        setPending(true)
        void writeHeel(sessionId, enabled).then(value => { setHeel(value) }, error => {
          props.reportFailure?.(t('mode.failed', { message: error instanceof Error ? error.message : String(error) }))
        }).finally(() => setPending(false))
      }
      const primitives = primitivesOf()
      const info = h(primitives?.Tooltip ?? 'span', primitives ? {
        label: t('mode.description'), side: 'top', delayMs: 300, maxWidth: 300, portal: true, openOnClick: true,
      } : { title: t('mode.description') },
      primitives
        ? h(primitives.Button, { variant: 'ghost', size: 'sm', style: heelStyles.infoButton, 'aria-label': t('mode.infoLabel') },
          h(primitives.IconInfoOutlineRegular, { size: 11, 'aria-hidden': 'true' }))
        : h('span', { style: { color: 'var(--dsw-alias-label-caption)' } }, 'i'))
      return h('div', { style: heelStyles.row, 'data-dsh-acpet': 'heel' },
        h('span', { style: heelStyles.label }, h('span', null, t('mode.label')), info),
        primitives
          ? h(primitives.Switch, {
            style: { position: 'static' },
            checked: heel,
            disabled: props.locked === true || pending,
            label: t('mode.label'),
            onChange: select,
          })
          : h(FallbackSwitch, { checked: heel, disabled: props.locked === true || pending, label: t('mode.label'), onChange: select }))
    }

    /** Resolve the UI primitives once; absence degrades to a styled fallback. */
    let primitivesCache = null
    let primitivesResolved = false
    function primitivesOf() {
      if (primitivesResolved) return primitivesCache
      primitivesResolved = true
      try {
        primitivesCache = require('@deepseek-ai/dsh-client-ui-primitives')
      } catch {
        primitivesCache = null
      }
      return primitivesCache
    }


    const KENNEL_ENTRY = 'dsh-acpet-kennel'
    const KENNEL_ROW_KEY = 'dsh-acpet#dsh-acpet-kennel'

    const kennelZh = {
      'title': '犬舍设置',
      'subtitle': '这些值属于 Kennel 组件自己的 Cordis 条目，保存后立即生效；未改动的字段保持继承。',
      'sectionLimits': '容量',
      'maxRunningPerSession': '每会话最多运行',
      'maxRunningGlobal': '全局最多运行',
      'limitsHint': '超限时拒绝新狗，并列出可以停的候选。',
      'sectionBehaviour': '行为',
      'allowAdopt': '允许认领',
      'allowAdoptHint': '允许本会话认领同工作区其它会话停下的狗。',
      'stopGraceMs': '停止宽限（毫秒）',
      'stopGraceHint': 'cancel 之后等这么久，仍未退出则强杀。',
      'boardRefreshMs': '看板刷新（毫秒）',
      'boardRefreshHint': '服务端推送的去抖与首帧节奏；轮询已不再使用。',
      'stateFile': '状态文件',
      'stateFileHint': '只读：按 profile 分开存放，路径由 $DSH_HOME 与插件 dataDir 决定。',
      'summary': '容量 {perSession}/{global} · 认领 {adopt} · 宽限 {grace}ms',
      'summaryEmpty': '未配置（使用默认值）',
      'on': '开',
      'off': '关',
      'save': '保存',
      'saving': '保存中…',
      'discard': '放弃更改',
      'saved': '已保存',
      'unsaved': '未保存',
      'readOnly': '当前部署的配置为只读。',
      'unavailable': '这个 profile 还没有为犬舍提供配置命名空间。',
      'saveRejected': '宿主拒绝了这次保存；你的编辑仍保留。',
      'errorNumber': '“{field}”必须是非负整数。',
    }
    const kennelEn = {
      'title': 'Kennel settings',
      'subtitle': 'These values belong to the Kennel component’s own Cordis entry; saving applies them immediately and untouched fields stay inherited.',
      'sectionLimits': 'Capacity',
      'maxRunningPerSession': 'Max running per session',
      'maxRunningGlobal': 'Max running overall',
      'limitsHint': 'Over the limit a new dog is refused with the candidates that could be stopped.',
      'sectionBehaviour': 'Behaviour',
      'allowAdopt': 'Allow adoption',
      'allowAdoptHint': 'Lets this session adopt stopped dogs left by other sessions in the same workspace.',
      'stopGraceMs': 'Stop grace (ms)',
      'stopGraceHint': 'How long to wait after cancel before the process is killed.',
      'boardRefreshMs': 'Board refresh (ms)',
      'boardRefreshHint': 'Server-side debounce and first-frame pacing; the board no longer polls.',
      'stateFile': 'State file',
      'stateFileHint': 'Read-only: one document per profile, located from $DSH_HOME and the plugin dataDir.',
      'summary': 'Capacity {perSession}/{global} · adoption {adopt} · grace {grace}ms',
      'summaryEmpty': 'Not configured (defaults apply)',
      'on': 'on',
      'off': 'off',
      'save': 'Save',
      'saving': 'Saving…',
      'discard': 'Discard changes',
      'saved': 'Saved',
      'unsaved': 'Unsaved',
      'readOnly': 'Configuration is read-only here.',
      'unavailable': 'This profile serves no configuration namespace for the kennel yet.',
      'saveRejected': 'The host rejected this save; your edits are kept.',
      'errorNumber': '"{field}" must be a non-negative whole number.',
    }

    const KENNEL_FIELDS = ['maxRunningPerSession', 'maxRunningGlobal', 'stopGraceMs', 'boardRefreshMs']
    const KENNEL_NS = 'dsh-acpet.kennel'

    function toKennelDraft(value) {
      const source = value ?? {}
      return {
        maxRunningPerSession: String(source.maxRunningPerSession ?? 8),
        maxRunningGlobal: String(source.maxRunningGlobal ?? 16),
        stopGraceMs: String(source.stopGraceMs ?? 15000),
        boardRefreshMs: String(source.boardRefreshMs ?? 1500),
        allowAdopt: source.allowAdopt !== false,
      }
    }

    function KennelPanel(props) {
      const form = props.configForm
      const t = props.t
      const snapshot = useConfigForm(form)
      const value = snapshot?.value
      const [draft, setDraft] = React.useState(() => toKennelDraft(value))
      const [dirty, setDirty] = React.useState(false)
      const [saving, setSaving] = React.useState(false)
      const [failed, setFailed] = React.useState(null)
      const source = React.useRef(null)
      React.useEffect(() => {
        if (dirty || !value || source.current === value) return
        source.current = value
        setDraft(toKennelDraft(value))
      }, [value, dirty])
      if (props.view === 'summary') {
        // The host renders this same component as the plugins-list summary row;
        // returning the form there is what made the kennel settings look doubled.
        const current = snapshot?.value
        if (!current) return h('span', null, t('summaryEmpty'))
        return h('span', null, t('summary', {
          perSession: current.maxRunningPerSession ?? 8,
          global: current.maxRunningGlobal ?? 16,
          adopt: current.allowAdopt === false ? t('off') : t('on'),
          grace: current.stopGraceMs ?? 15000,
        }))
      }
      if (!snapshot) return h('p', { style: styles.notice }, t('unavailable'))
      if (snapshot.status === 'unavailable') return h('p', { style: styles.notice }, t('unavailable'))
      const writable = snapshot.writable !== false
      const disabled = !writable || saving
      const numbers = KENNEL_FIELDS.map(field => [field, draft[field]]).filter(([, text]) => !/^\d+$/.test(String(text)))
      const buildOps = () => {
        const ops = []
        for (const field of KENNEL_FIELDS) {
          const next = Number(draft[field])
          if (next !== value?.[field]) ops.push({ op: 'set', path: [field], value: next })
        }
        if (draft.allowAdopt !== (value?.allowAdopt !== false)) ops.push({ op: 'set', path: ['allowAdopt'], value: draft.allowAdopt })
        return ops
      }
      const ops = buildOps()
      const canSave = dirty && ops.length > 0 && numbers.length === 0 && !disabled
      const edit = patch => { setDraft(previous => Object.assign({}, previous, patch)); setDirty(true); setFailed(null) }
      const save = async () => {
        if (!canSave) return
        setSaving(true)
        setFailed(null)
        try {
          const accepted = await form.mutate(ops, snapshot.revision)
          if (accepted) setDirty(false)
          else setFailed(t('saveRejected'))
        } catch (error) {
          setFailed(String(error?.message ?? error))
        } finally { setSaving(false) }
      }
      const discard = () => { setDraft(toKennelDraft(value)); setDirty(false); setFailed(null) }
      return h('div', { style: styles.root },
        h('div', { style: styles.header },
          h('div', { style: styles.title }, t('title'), dirty ? h('span', { style: styles.unsaved }, t('unsaved')) : null),
          h('p', { style: styles.subtitle }, t('subtitle'))),
        writable ? null : h('p', { style: styles.notice }, t('readOnly')),
        h('section', { style: styles.section, 'data-dsh-acpet-section': 'limits' },
          h('div', { style: styles.sectionHead }, h('span', { style: styles.sectionTitle }, t('sectionLimits'))),
          h('p', { style: styles.sectionHint }, t('limitsHint')),
          h('div', { style: styles.grid2 },
            h(Field, { label: t('maxRunningPerSession') },
              h('input', { style: styles.input, type: 'number', min: 1, step: 1, value: draft.maxRunningPerSession, disabled, onChange: event => edit({ maxRunningPerSession: event.target.value }) })),
            h(Field, { label: t('maxRunningGlobal') },
              h('input', { style: styles.input, type: 'number', min: 1, step: 1, value: draft.maxRunningGlobal, disabled, onChange: event => edit({ maxRunningGlobal: event.target.value }) })))),
        h('section', { style: styles.section, 'data-dsh-acpet-section': 'behaviour' },
          h('div', { style: styles.sectionHead }, h('span', { style: styles.sectionTitle }, t('sectionBehaviour'))),
          h(ToggleRow, { title: t('allowAdopt'), hint: t('allowAdoptHint'), checked: draft.allowAdopt, disabled, onChange: next => edit({ allowAdopt: next }) }),
          h('div', { style: withStyle(styles.grid2, styles.rowDivider, { paddingTop: 10 }) },
            h(Field, { label: t('stopGraceMs'), hint: t('stopGraceHint') },
              h('input', { style: styles.input, type: 'number', min: 0, step: 1000, value: draft.stopGraceMs, disabled, onChange: event => edit({ stopGraceMs: event.target.value }) })),
            h(Field, { label: t('boardRefreshMs'), hint: t('boardRefreshHint') },
              h('input', { style: styles.input, type: 'number', min: 200, step: 100, value: draft.boardRefreshMs, disabled, onChange: event => edit({ boardRefreshMs: event.target.value }) })))),
        h('section', { style: styles.section },
          h('div', { style: styles.sectionHead }, h('span', { style: styles.sectionTitle }, t('stateFile'))),
          h('p', { style: styles.sectionHint }, t('stateFileHint'))),
        h('div', { style: styles.actions },
          failed ? h('p', { style: styles.failed, role: 'status' }, failed)
            : numbers.length > 0 && dirty ? h('p', { style: styles.failed, role: 'status' }, t('errorNumber', { field: numbers[0][0] }))
              : null,
          h('button', { type: 'button', style: styles.button, disabled: !dirty || disabled, onClick: discard }, t('discard')),
          h('button', { type: 'button', style: styles.buttonPrimary, disabled: !canSave, onClick: save }, saving ? t('saving') : t('save'))))
    }

    return {
      inject: ['slots', 'locale', 'configForms'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-acpet:locale')
        ctx.effect(() => ctx.locale.register(BOARD_NS, { zh: boardZh, en: boardEn }), 'dsh-acpet:board-locale')
        const t = ctx.locale.bind(NS)
        const bt = ctx.locale.bind(BOARD_NS)
        const configForm = ctx.configForms.get(ENTRY_ID)
        ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () =>
          ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: ROW_KEY,
            locale: NS,
            inject: () => ({ configForm, t }),
          }, Entry))), 'dsh-acpet:config-page')

        ctx.effect(() => ctx.locale.register(KENNEL_NS, { zh: kennelZh, en: kennelEn }), 'dsh-acpet:kennel-locale')
        const kennelForm = ctx.configForms.get(KENNEL_ENTRY)
        const kt = ctx.locale.bind(KENNEL_NS)
        ctx.effect(() => ctx.configForms.whileServed([KENNEL_ENTRY], () =>
          ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
            name: 'plugins.row.config',
            key: KENNEL_ROW_KEY,
            locale: KENNEL_NS,
            inject: () => ({ configForm: kennelForm, t: kt }),
          }, KennelPanel))), 'dsh-acpet:kennel-config-page')

        // The Heel switch lives in the model / reasoning menu, beside the shipped
        // "Enable agent teamwork" switch, and uses the same primitives.
        ctx.effect(() => ctx.locale.register(HEEL_NS, { zh: heelZh, en: heelEn }), 'dsh-acpet:heel-locale')
        ctx.effect(() => ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'dsh-acpet-heel',
          order: 10,
          locale: HEEL_NS,
          inject: sessionId => ({ sessionId }),
        }, HeelToggle)), 'dsh-acpet:heel-switch')

        // The kennel tab exists in this bundle even when the kennel row is off;
        // it reports that state instead of pretending to be missing.
        const tabs = ctx.get?.('sidebarRightTabs')
        if (tabs?.register) {
          ctx.effect(() => tabs.register({
            id: BOARD_TAB_ID,
            kind: BOARD_TAB_ID,
            priority: 'extension',
            title: () => bt('tab'),
            guide: [{ id: BOARD_TAB_ID, order: 90, title: () => bt('title'), description: () => bt('guide') }],
          }), 'dsh-acpet:board-tab-type')
          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab',
            key: BOARD_TAB_ID,
            locale: BOARD_NS,
            inject: () => ({ ctx, t: bt }),
          }, KennelBoard)), 'dsh-acpet:board-tab')
          ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register({
            name: 'sidebar.right.pane.tab.title',
            key: BOARD_TAB_ID,
            locale: BOARD_NS,
            inject: () => ({ t: bt }),
          }, BoardTitle)), 'dsh-acpet:board-tab-title')
        }
      },
    }
  },
})

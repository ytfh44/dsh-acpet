/**
 * Evidence: what counts as "this was actually done".
 *
 * The floor exists so a walker never accepts "I finished" on its own word. It
 * recognises the three forms a coding agent can show: command output, a test
 * result, and a diff. Anything else is not evidence, and saying so is the point.
 * @module dsh-acpet/walker/evidence
 */

/** Test-result shapes across common runners. */
const TEST_PATTERNS = [
  /\b\d+\s+passing\b/i,
  /\bpass(?:ed)?\s*[::]?\s*\d+/i,
  /\b\d+\s+passed\b/i,
  /\b(?:tests?|test suites?)\s*[:=]\s*\d/i,
  /^ok\s+\d+\s+test/im,
  /(?:✓|✔)\s+\d+\s+test/i,
  /BUILD SUCCESS/i,
  /\b0\s+fail(?:ed|ing)?\b/i,
]

/** Diff shapes: unified diff, git diff header, or a hunk marker. */
const DIFF_PATTERNS = [
  /^diff --git /m,
  /^\+\+\+ /m,
  /^@@ -\d+(?:,\d+)? \+\d+/m,
  /^\d+ files? changed/m,
]

/** Command-output shapes: a fenced block containing an obvious command or its output. */
const COMMAND_PATTERNS = [
  /```[a-z]*\n\s*(?:\$|>|PS>|C:\\\\|~\/|\/)[^\n]*\n/is,
  /^\s*(?:\$|>|PS>)\s+\S+/m,
  /\bexit(?:ed)?\s+(?:code\s+)?0\b/i,
  /\bpnpm\s+(?:run\s+)?test\b/,
  /\bnpm\s+(?:run\s+)?test\b/,
]

/**
 * Classify a report's text into the evidence kinds it contains.
 * @param {unknown} text - the dog's (or walker's) report.
 * @returns {{ok: boolean, kinds: string[], matched: string[]}} verdict.
 */
export function inspectEvidence(text) {
  const value = typeof text === 'string' ? text : ''
  if (value.trim().length === 0) return { ok: false, kinds: [], matched: [] }
  const kinds = []
  const matched = []
  const add = (kind, pattern) => {
    const hit = pattern.test(value) || (pattern.flags.includes('m') ? false : false)
    if (hit) {
      if (!kinds.includes(kind)) kinds.push(kind)
      matched.push(String(pattern))
    }
  }
  for (const pattern of TEST_PATTERNS) add('test', pattern)
  for (const pattern of DIFF_PATTERNS) add('diff', pattern)
  for (const pattern of COMMAND_PATTERNS) add('command', pattern)
  return { ok: kinds.length > 0, kinds, matched }
}

/**
 * Merge the built-in floor with an objective's own extra clauses.
 *
 * The floor is non-negotiable; an objective may only add requirements.
 * @param {string} [objective] - caller text, may contain "必须/验收/evidence" clauses.
 * @returns {{floor: string, extra: string[]}} the rule the walker is given.
 */
export function evidenceRule(objective) {
  const value = typeof objective === 'string' ? objective : ''
  const extra = value
    .split(/\r?\n|[。；;]/)
    .map(line => line.trim())
    .filter(line => /(验收|必须|evidence|acceptance|proof|证据)/i.test(line))
  return {
    floor: '完成必须有可复现证据：命令输出、测试结果、或文件差异（diff）三者至少一种；没有证据一律视为未完成。',
    extra,
  }
}

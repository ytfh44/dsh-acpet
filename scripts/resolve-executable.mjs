/**
 * PATH-aware executable resolution for standalone scripts.
 *
 * The plugin itself resolves through `ctx.subprocess`; scripts that run outside
 * the harness need the same behaviour on Windows, where `spawn` does not apply
 * PATHEXT and a bare `opencode` finds nothing.
 * @module dsh-acpet/scripts/resolve-executable
 */

import { spawnSync } from 'node:child_process'
import { access, readdir, stat } from 'node:fs/promises'
import { delimiter, extname, isAbsolute, join } from 'node:path'

/**
 * Resolve one command to an absolute executable path.
 * @param {string} command - bare name or absolute path.
 * @returns {Promise<string>} the resolved path.
 */
export async function resolveExecutable(command) {
  if (isAbsolute(command)) {
    await access(command)
    return command
  }
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : ['']
  const entries = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  // Prefer a real executable over a .cmd/.bat shim: .cmd needs a shell to start
  // and would fail as a direct spawn, so scan one extension across every PATH
  // entry before moving to the next extension.
  const ordered = process.platform === 'win32'
    ? ['.exe', '.com', '.bat', '.cmd'].filter(extension => extensions.includes(extension.toUpperCase()) || extensions.includes(extension))
    : ['']
  for (const extension of ordered) {
    for (const entry of entries) {
      const candidate = join(entry, extname(command) ? command : command + extension)
      try {
        const info = await stat(candidate)
        if (info.isFile()) return candidate
      } catch { /* not this one */ }
    }
  }
  throw new Error('cannot resolve executable: ' + command)
}

/**
 * Verify that a path really starts, which rules out broken shims (a bun bin that
 * lost its remap, for instance) before they become a confusing exit 255.
 * @param {string} path - candidate executable.
 * @returns {Promise<{ok: boolean, detail: string}>}
 */
export async function verifyExecutable(path) {
  try {
    const result = spawnSync(path, ['--version'], { timeout: 20000, encoding: 'utf8', windowsHide: true })
    if (result.error) return { ok: false, detail: String(result.error.message) }
    if (result.status !== 0) return { ok: false, detail: (result.stderr || result.stdout || '').trim().slice(0, 400) }
    return { ok: true, detail: (result.stdout || result.stderr || '').trim().slice(0, 200) }
  } catch (error) {
    return { ok: false, detail: String(error?.message ?? error) }
  }
}

/**
 * Enumerate candidate executables for a failed resolution message.
 * @param {string} command - bare command name.
 * @returns {Promise<string[]>} nearby paths that exist.
 */
export async function candidatesFor(command) {
  const found = []
  for (const entry of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    try {
      for (const name of await readdir(entry)) {
        if (name.toLowerCase().startsWith(command.toLowerCase() + '.')) found.push(join(entry, name))
      }
    } catch { /* unreadable PATH entry */ }
  }
  return found
}

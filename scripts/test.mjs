#!/usr/bin/env node
/**
 * Run the offline suites. Node 26 treats a bare directory argument as a module
 * path, so this script collects the files itself.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dirname } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const files = ['test/unit', 'test/integration'].flatMap(folder =>
  readdirSync(join(root, folder)).filter(name => name.endsWith('.test.js')).map(name => join(root, folder, name)))
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', cwd: root })
process.exit(result.status ?? 1)

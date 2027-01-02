/**
 * Points the hooks of zsh and Claude Code at `extension/hooks/`. Run it once on a Mac that has the hooks,
 * from the checkout that the Mac is to use.
 *
 *   npx tsx scripts/migrate-hooks.ts --dry-run   says what would change
 *   npx tsx scripts/migrate-hooks.ts             changes it, after a backup
 *
 * See `docs/hooks.md`.
 */
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { migrateHooks } from './lib/hook-paths'

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    'repo': { type: 'string' },
  },
})

const done = await migrateHooks({
  home: homedir(),
  repo: values.repo ? resolve(values.repo) : join(dirname(fileURLToPath(import.meta.url)), '..'),
  dryRun: values['dry-run'],
  now: () => new Date(),
  say: text => console.info(text),
})
process.exitCode = done ? 0 : 1

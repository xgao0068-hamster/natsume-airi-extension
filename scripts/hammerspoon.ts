/**
 * Retires Hammerspoon, and brings it back. Run it on the Mac that has Natsume.
 *
 *   npx tsx scripts/hammerspoon.ts check   what still keeps Hammerspoon in use; changes nothing
 *   npx tsx scripts/hammerspoon.ts off     retire it (refused while `check` lists something)
 *   npx tsx scripts/hammerspoon.ts on      the way back
 *
 * Nothing runs it by itself. See `docs/hammerspoon-retire.md`.
 */
import type { SwitchDeps } from './lib/hammerspoon'

import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { askMoved, check, off, on, runProgram } from './lib/hammerspoon'

const dir = join(homedir(), 'Library', 'Application Support', 'natsume')

const deps: SwitchDeps = {
  dir,
  askMoved: () => askMoved(join(dir, 'natsume.sock')),
  readText: path => readFile(path, 'utf8'),
  writeText: (path, text) => writeFile(path, text, { flag: 'wx' }),
  rename,
  remove: path => rm(path, { force: true }),
  run: runProgram,
  sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
  say: text => console.info(text),
}

async function main(command: string | undefined): Promise<boolean> {
  if (command === 'off')
    return off(deps)
  if (command === 'on')
    return on(deps)
  if (command === 'check') {
    const reasons = await check(deps)
    console.info(reasons.length === 0 ? '可以停用 Hammerspoon。' : reasons.map(reason => `- ${reason}`).join('\n'))
    return reasons.length === 0
  }
  console.info('用法：npx tsx scripts/hammerspoon.ts check | off | on')
  return false
}

try {
  process.exitCode = await main(process.argv[2]) ? 0 : 1
}
catch (error) {
  if (!(error instanceof Error) || !('code' in error))
    throw error
  console.error(`操作未完成，无法读写停用记录（${error.code}）。请检查目录权限，保留记录后重试。`)
  process.exitCode = 1
}

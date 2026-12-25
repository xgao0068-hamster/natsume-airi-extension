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

import { execFile } from 'node:child_process'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { check, off, on } from './lib/hammerspoon'

const dir = join(homedir(), 'Library', 'Application Support', 'natsume')
const ASK_MS = 5000
const MAX_REPLY = 64 * 1024

function askMoved(): Promise<readonly string[] | undefined> {
  return new Promise((resolve) => {
    const socket = createConnection(join(dir, 'natsume.sock'))
    let text = ''
    const done = (moved?: readonly string[]): void => {
      socket.destroy()
      resolve(moved)
    }
    socket.setTimeout(ASK_MS, () => done())
    socket.on('error', () => done())
    socket.on('close', () => done())
    socket.on('connect', () => socket.write('{"v":1,"type":"moved"}\n'))
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8')
      const end = text.indexOf('\n')
      if (end < 0) {
        if (text.length > MAX_REPLY)
          done()
        return
      }
      try {
        const reply = JSON.parse(text.slice(0, end)) as { ok?: unknown, moved?: unknown }
        done(reply.ok === true && Array.isArray(reply.moved) ? reply.moved.filter((item): item is string => typeof item === 'string') : undefined)
      }
      catch {
        done()
      }
    })
  })
}

const deps: SwitchDeps = {
  dir,
  askMoved,
  readText: path => readFile(path, 'utf8'),
  writeText: (path, text) => writeFile(path, text, 'utf8'),
  remove: path => rm(path, { force: true }),
  run: (program, args) => new Promise((resolve) => {
    execFile(program, [...args], { timeout: 15_000 }, (error, stdout) => {
      // A program that could not be started has a text as its code, such as `ENOENT`.
      const code = !error ? 0 : typeof error.code === 'number' ? error.code : typeof error.code === 'string' ? undefined : 1
      resolve({ code, stdout: String(stdout) })
    })
  }),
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

process.exitCode = await main(process.argv[2]) ? 0 : 1

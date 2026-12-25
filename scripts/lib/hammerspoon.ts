/**
 * The switch that retires Hammerspoon, and the way back.
 *
 * `off` refuses while anything is not the extension's yet: it asks the running extension what it took over,
 * and never goes by the file `moved`. Then it writes the file that makes `hammerspoon/init.lua` start
 * nothing, turns off "launch at login", and quits Hammerspoon. No file and no setting is deleted.
 * `on` needs neither AIRI nor the extension.
 */
import { execFile } from 'node:child_process'

import { resolveBodyOwner } from '../../extension/main/body-owner'
import { MOVED_ITEMS } from '../../extension/main/moved'

/**
 * Everything that must be taken over. `listen` is named here by itself, so that nothing is retired while
 * Hammerspoon still hears you.
 */
export const REQUIRED_ITEMS: readonly string[] = [...new Set<string>([...MOVED_ITEMS, 'listen'])]

/** `core/retired.lua` looks for the same name. */
export const OFF_FILE = 'hammerspoon-off'
/** The command line tool inside the application, for a Mac whose PATH has no `hs`. */
export const BUNDLED_HS = '/Applications/Hammerspoon.app/Contents/Frameworks/hs/hs'
/** `hs.application:kill()` on itself: it quits as from its menu, and no permission prompt comes. */
const QUIT_LUA = 'hs.timer.doAfter(0.3, function() hs.application.applicationForPID(hs.processInfo.processID):kill() end)'
const RELOAD_LUA = 'hs.timer.doAfter(0.3, hs.reload)'
const RUN_MS = 15_000
const WAIT_MS = 500
const TRIES = 30

export interface Ran {
  /** The exit code. `undefined`: the program could not be started. */
  code: number | undefined
  stdout: string
}

export interface SwitchDeps {
  /** `~/Library/Application Support/natsume`. */
  dir: string
  /** The answer to `moved` of the running extension. `undefined`: nobody answered. */
  askMoved: () => Promise<readonly string[] | undefined>
  readText: (path: string) => Promise<string>
  writeText: (path: string, text: string) => Promise<void>
  remove: (path: string) => Promise<void>
  run: (program: string, args: readonly string[]) => Promise<Ran>
  sleep: (ms: number) => Promise<void>
  say: (text: string) => void
}

/** Runs a program with no input. */
export function runProgram(program: string, args: readonly string[], timeoutMs = RUN_MS): Promise<Ran> {
  return new Promise((resolve) => {
    const child = execFile(program, [...args], { timeout: timeoutMs }, (error, stdout) => {
      // A program that could not be started has a text as its code, such as `ENOENT`.
      const code = !error ? 0 : typeof error.code === 'number' ? error.code : typeof error.code === 'string' ? undefined : 1
      resolve({ code, stdout: String(stdout) })
    })
    // Its input is a pipe that stays open. `hs` reads a pipe to its end before it runs the line.
    child.stdin?.end()
  })
}

const path = (deps: SwitchDeps, name: string): string => `${deps.dir}/${name}`

async function read(deps: SwitchDeps, name: string): Promise<string | undefined> {
  try {
    return await deps.readText(path(deps, name))
  }
  catch {
    return undefined
  }
}

/** What still keeps Hammerspoon in use, in words. Empty: it can be retired. */
export async function check(deps: SwitchDeps): Promise<string[]> {
  const out: string[] = []
  const body = await resolveBodyOwner(path(deps, 'body-owner'), deps.readText)
  if (!body.openWindow)
    out.push('桌面上的她还归 Hammerspoon（body-owner 不是 extension）')
  const launcher = await read(deps, 'launcher-owner')
  if (!launcher || launcher.length > 64 || launcher.trim() !== 'raycast')
    out.push('启动器还归 Hammerspoon（launcher-owner 不是 raycast）')
  const moved = await deps.askMoved()
  if (!moved) {
    out.push('扩展没有回答：先打开 AIRI，确认夏目扩展已经启用')
    return out
  }
  const missing = REQUIRED_ITEMS.filter(item => !moved.includes(item))
  if (missing.length > 0) {
    // These two wait for a permission that nothing asks for, so the name alone would not say what to do.
    const unheard = missing.filter(item => item === 'keys' || item === 'typing')
    const hint = unheard.length > 0 ? `（${unheard.join('、')} 要先给 AIRI 开「输入监控」）` : ''
    out.push(`这些还没归扩展：${missing.join('、')}${hint}`)
  }
  return out
}

/** Runs a line of Lua in the running Hammerspoon. `-a`: it never starts it, and never asks to. */
async function hs(deps: SwitchDeps, code: string): Promise<string | undefined> {
  const args = ['-a', '-q', '-c', code]
  let ran = await deps.run('hs', args)
  if (ran.code === undefined)
    ran = await deps.run(BUNDLED_HS, args)
  return ran.code === 0 ? ran.stdout.trim() : undefined
}

async function running(deps: SwitchDeps): Promise<boolean> {
  return (await deps.run('/usr/bin/pgrep', ['-x', 'Hammerspoon'])).code === 0
}

async function until(deps: SwitchDeps, done: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < TRIES; i++) {
    if (await done())
      return true
    await deps.sleep(WAIT_MS)
  }
  return false
}

async function autoLaunch(deps: SwitchDeps, set?: boolean): Promise<boolean | undefined> {
  const answer = await hs(deps, `return tostring(hs.autoLaunch(${set === undefined ? '' : set}))`)
  return answer === 'true' ? true : answer === 'false' ? false : undefined
}

/** Retires Hammerspoon. `false`: nothing was changed, or what was changed was put back. */
export async function off(deps: SwitchDeps): Promise<boolean> {
  const kept = await read(deps, OFF_FILE)
  if (kept === undefined) {
    const reasons = await check(deps)
    if (reasons.length > 0) {
      deps.say('不能停用 Hammerspoon，什么都没改：')
      for (const reason of reasons)
        deps.say(`  - ${reason}`)
      return false
    }
  }
  if (!await running(deps)) {
    if (kept !== undefined) {
      deps.say('已经停用了，Hammerspoon 没在运行。')
      return true
    }
    deps.say('Hammerspoon 没在运行，关不了它的开机启动。先打开它再停用。什么都没改。')
    return false
  }
  const before = await autoLaunch(deps)
  if (before === undefined) {
    deps.say('命令行连不上 Hammerspoon（hs）。什么都没改。')
    return false
  }
  // The first `off` knows what to put back. A second one must not write over it.
  if (kept === undefined)
    await deps.writeText(path(deps, OFF_FILE), `autoLaunch=${before}\n`)
  if (await autoLaunch(deps, false) !== false) {
    if (kept === undefined) {
      await deps.remove(path(deps, OFF_FILE))
      await autoLaunch(deps, before)
    }
    deps.say('关不掉开机启动，已经改回原样。')
    return false
  }
  deps.say('开机启动：已关。')
  await hs(deps, QUIT_LUA)
  const gone = async (): Promise<boolean> => !await running(deps)
  if (!await until(deps, gone)) {
    await deps.run('/usr/bin/killall', ['Hammerspoon'])
    if (!await until(deps, gone)) {
      deps.say('Hammerspoon 退不掉。停用标记已经写好，手动退出它即可；再打开也不会起任何插件。')
      return false
    }
  }
  deps.say('Hammerspoon：已退出。文件和设置都没删。退回：npx tsx scripts/hammerspoon.ts on')
  return true
}

/** Starts Hammerspoon again, as it was before `off`. */
export async function on(deps: SwitchDeps): Promise<boolean> {
  const kept = await read(deps, OFF_FILE)
  if (kept === undefined) {
    deps.say('没有停用过（没有停用标记），什么都没改。')
    return true
  }
  await deps.remove(path(deps, OFF_FILE))
  if (await running(deps)) {
    await hs(deps, RELOAD_LUA)
    await deps.sleep(2 * WAIT_MS)
  }
  else {
    await deps.run('/usr/bin/open', ['-g', '-a', 'Hammerspoon'])
  }
  if (!await until(deps, async () => await hs(deps, 'return "ready"') === 'ready')) {
    deps.say('停用标记已经删掉，但 Hammerspoon 没起来：手动打开它，再在它的设置里打开开机启动。')
    return false
  }
  if (kept.trim() === 'autoLaunch=false') {
    deps.say('Hammerspoon：已起来。停用前没开开机启动，保持关着。')
    return true
  }
  if (await autoLaunch(deps, true) !== true) {
    deps.say('Hammerspoon 已起来，但开机启动没打开：在它的设置里手动打开。')
    return false
  }
  deps.say('Hammerspoon：已起来，开机启动已开。')
  return true
}

/**
 * The switch that retires Hammerspoon, and the way back.
 *
 * `off` refuses while anything is not the extension's yet: it asks the running extension what it took over,
 * and never goes by the file `moved`. Then it writes the file that makes `hammerspoon/init.lua` start
 * nothing, turns off "launch at login", and quits Hammerspoon. No file and no setting is deleted.
 * `on` needs neither AIRI nor the extension.
 */
import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'

import { resolveBodyOwner } from '../../extension/main/body-owner'
import { MOVED_ITEMS } from '../../extension/main/moved'
import { errorCode } from '../../extension/main/ports'

/**
 * Everything that must be taken over. `listen` is named here by itself, so that nothing is retired while
 * Hammerspoon still hears you.
 */
export const REQUIRED_ITEMS: readonly string[] = [...new Set<string>([...MOVED_ITEMS, 'listen'])]

/** `core/retired.lua` looks for the same name. */
export const OFF_FILE = 'hammerspoon-off'
// Only OFF_FILE suppresses startup. Renaming it keeps the original value across retries.
const RESTORE_FILE = 'hammerspoon-restore'
/** The command line tool inside the application, for a Mac whose PATH has no `hs`. */
export const BUNDLED_HS = '/Applications/Hammerspoon.app/Contents/Frameworks/hs/hs'
/** `hs.application:kill()` on itself: it quits as from its menu, and no permission prompt comes. */
const QUIT_LUA = 'hs.timer.doAfter(0.3, function() hs.application.applicationForPID(hs.processInfo.processID):kill() end)'
const RELOAD_LUA = 'hs.timer.doAfter(0.3, hs.reload)'
const RUN_MS = 15_000
const WAIT_MS = 500
const TRIES = 30

const ASK_MS = 5000
const MAX_REPLY = 64 * 1024

type MovedReply = readonly string[] | 'unsupported' | undefined

export function askMoved(socketPath: string): Promise<MovedReply> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath)
    let text = ''
    const done = (moved?: MovedReply): void => {
      socket.destroy()
      resolve(moved)
    }
    socket.setTimeout(ASK_MS, () => done())
    socket.on('error', () => done())
    socket.on('close', () => done())
    socket.on('connect', () => socket.write('{"v":1,"type":"moved-status"}\n'))
    socket.on('data', (chunk) => {
      text += chunk.toString('utf8')
      const end = text.indexOf('\n')
      if (end < 0) {
        if (text.length > MAX_REPLY)
          done()
        return
      }
      try {
        const reply = JSON.parse(text.slice(0, end)) as { ok?: unknown, reason?: unknown, moved?: unknown }
        if (reply.ok === false && reply.reason === 'invalid')
          return done('unsupported')
        done(reply.ok === true && Array.isArray(reply.moved) ? reply.moved.filter((item): item is string => typeof item === 'string') : undefined)
      }
      catch {
        done()
      }
    })
  })
}

export interface Ran {
  /** The exit code. `undefined`: the program could not be started. */
  code: number | undefined
  stdout: string
}

export interface SwitchDeps {
  /** `~/Library/Application Support/natsume`. */
  dir: string
  /** The answer to `moved-status` of the running extension. `undefined`: nobody answered. */
  askMoved: () => Promise<MovedReply>
  readText: (path: string) => Promise<string>
  writeText: (path: string, text: string) => Promise<void>
  rename: (from: string, to: string) => Promise<void>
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

const path = (deps: Pick<SwitchDeps, 'dir'>, name: string): string => `${deps.dir}/${name}`

async function readMarker(deps: SwitchDeps, name: typeof OFF_FILE | typeof RESTORE_FILE): Promise<string | undefined> {
  try {
    return await deps.readText(path(deps, name))
  }
  catch (error) {
    if (errorCode(error) !== 'ENOENT')
      throw error
    return undefined
  }
}

/** What still keeps Hammerspoon in use, in words. Empty: it can be retired. */
export async function check(deps: Pick<SwitchDeps, 'dir' | 'readText' | 'askMoved'>): Promise<string[]> {
  const out: string[] = []
  const body = await resolveBodyOwner(path(deps, 'body-owner'), deps.readText)
  if (!body.openWindow)
    out.push('桌面上的她还归 Hammerspoon（body-owner 不是 extension）')
  const launcher = await deps.readText(path(deps, 'launcher-owner')).catch(() => undefined)
  if (!launcher || launcher.length > 64 || launcher.trim() !== 'raycast')
    out.push('启动器还归 Hammerspoon（launcher-owner 不是 raycast）')
  const moved = await deps.askMoved()
  if (moved === 'unsupported') {
    out.push('当前夏目扩展不支持只读检查，请先升级扩展并重启 AIRI。')
    return out
  }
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

async function running(deps: SwitchDeps): Promise<boolean | undefined> {
  const { code } = await deps.run('/usr/bin/pgrep', ['-x', 'Hammerspoon'])
  return code === 0 ? true : code === 1 ? false : undefined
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

async function setAutoLaunch(deps: SwitchDeps, value: boolean): Promise<boolean> {
  await autoLaunch(deps, value)
  return await autoLaunch(deps) === value
}

function validRecord(record: string): boolean {
  return /^autoLaunch=(true|false)$/.test(record.trim())
}

/** Roll back only a new retirement. A previous one belongs to the earlier caller. */
async function failedOff(deps: SwitchDeps, reason: string, fresh: boolean): Promise<false> {
  deps.say(reason)
  if (!fresh)
    deps.say('停用未完成，已保留原停用标记。请重试 off，或用 on 恢复。')
  else if (await on(deps))
    deps.say('本次停用已回滚，可以重试 off。')
  return false
}

export async function off(deps: SwitchDeps): Promise<boolean> {
  if (await readMarker(deps, RESTORE_FILE) !== undefined) {
    deps.say('上次恢复未完成，请先重试 on。')
    return false
  }
  const kept = await readMarker(deps, OFF_FILE)
  if (kept !== undefined && !validRecord(kept)) {
    deps.say('停用标记损坏，无法确认原开机设置。什么都没改。')
    return false
  }
  if (kept === undefined) {
    const reasons = await check(deps)
    if (reasons.length > 0) {
      deps.say('不能停用 Hammerspoon，什么都没改：')
      for (const reason of reasons)
        deps.say(`  - ${reason}`)
      return false
    }
  }
  const live = await running(deps)
  if (live === undefined) {
    deps.say('无法确认 Hammerspoon 是否在运行，什么都没改。')
    return false
  }
  if (!live) {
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
  if (!await setAutoLaunch(deps, false))
    return failedOff(deps, '无法确认开机启动已关闭。', kept === undefined)
  deps.say('开机启动：已关。')
  await hs(deps, QUIT_LUA)
  const gone = async (): Promise<boolean> => await running(deps) === false
  if (!await until(deps, gone)) {
    if (await running(deps) === true)
      await deps.run('/usr/bin/killall', ['Hammerspoon'])
    if (!await until(deps, gone))
      return failedOff(deps, '无法确认 Hammerspoon 已退出。', kept === undefined)
  }
  deps.say('Hammerspoon：已退出。文件和设置都没删。退回：npx tsx scripts/hammerspoon.ts on')
  return true
}

/** Starts Hammerspoon again, as it was before `off`. */
export async function on(deps: SwitchDeps): Promise<boolean> {
  const pending = await readMarker(deps, RESTORE_FILE)
  const kept = await readMarker(deps, OFF_FILE)
  const record = pending ?? kept
  if (record === undefined) {
    deps.say('没有停用过（没有停用标记），什么都没改。')
    return true
  }
  if ((pending !== undefined && kept !== undefined) || !validRecord(record)) {
    deps.say('停用记录冲突或损坏，无法确认原开机设置。已保留记录，什么都没改。')
    return false
  }
  const before = record.trim() === 'autoLaunch=true'
  if (pending === undefined)
    await deps.rename(path(deps, OFF_FILE), path(deps, RESTORE_FILE))

  // init.lua makes IPC available even when retired. Only a normal startup loads core.
  const ready = async () => await hs(deps, 'return core and "ready" or "waiting"') === 'ready'
  const live = await running(deps)
  if (live === false)
    await deps.run('/usr/bin/open', ['-g', '-a', 'Hammerspoon'])
  else if (live && !await ready())
    await hs(deps, RELOAD_LUA)
  if (!await until(deps, ready)) {
    deps.say('恢复未完成，Hammerspoon 尚未就绪。已保留原开机设置，请重试 on。')
    return false
  }
  if (await autoLaunch(deps) !== before && !await setAutoLaunch(deps, before)) {
    deps.say('恢复未完成，Hammerspoon 已起来，但无法确认开机设置已恢复。请重试 on。')
    return false
  }
  await deps.remove(path(deps, RESTORE_FILE))
  deps.say(before ? 'Hammerspoon：已起来，开机启动已开。' : 'Hammerspoon：已起来。停用前没开开机启动，保持关着。')
  return true
}

/**
 * Asks the running extension over its control socket, and decides whether now is a time to restart AIRI.
 *
 * She is not changed while osu! runs, while a meeting or recording app is in front, while the microphone
 * is in use, or while she talks or answers. Only state words are read. The text of an event is not
 * looked at. The programs of the machine are run through `Machine`, so the tests replace them.
 */
import { lstat, readFile, readlink } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'

import { lstatOrUndefined } from './fs-util'
import { InstallError } from './install'

export interface Machine {
  /** Runs a program. Status -1: it does not end in time or cannot start. 127: it is not there. */
  run: (command: string, args: string[]) => Promise<{ status: number, stdout: string }>
  sleep: (ms: number) => Promise<void>
  now: () => number
  isPidAlive: (pid: number) => boolean
  uid: number
}

export interface QuietPaths {
  socketPath: string
  raycastDir: string
  home: string
  appBundle: string
  userData: string
}

/** How long the quit waits and watches before it asks AIRI to quit. */
export const OBSERVE_MS = 22_500
const LOOK_MS = 350
const ASK_EVERY_MS = 1900
const SUBSCRIBE_MS = 1600
const REPLY_LIMIT = 16 * 1024 * 1024

export class BusyError extends InstallError {
  constructor(reason: string) {
    super(`现在不换：${reason}。这次什么都没有改。`)
  }
}

/** One line to the socket and the first line back, also a refusal. `undefined` when there is no proper answer. */
function exchange(socketPath: string, command: Record<string, unknown>, timeoutMs = 3200): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve) => {
    const socket = createConnection(socketPath)
    let buffer = ''
    let settled = false
    const finish = (value?: Record<string, unknown>): void => {
      if (settled)
        return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      resolve(value)
    }
    const timer = setTimeout(() => finish(), timeoutMs)
    socket.setEncoding('utf8')
    socket.once('connect', () => socket.write(`${JSON.stringify({ v: 1, ...command })}\n`))
    socket.on('error', () => finish())
    socket.on('close', () => finish())
    socket.on('data', (data) => {
      buffer += data
      if (buffer.length > REPLY_LIMIT)
        return finish()
      const end = buffer.indexOf('\n')
      if (end < 0)
        return
      try {
        const reply = JSON.parse(buffer.slice(0, end)) as Record<string, unknown>
        finish(reply.v === 1 ? reply : undefined)
      }
      catch {
        finish()
      }
    })
  })
}

/** As `exchange`, for an answer that is ok. */
export async function askControl(socketPath: string, command: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown> | undefined> {
  const reply = await exchange(socketPath, command, timeoutMs)
  return reply?.ok === true ? reply : undefined
}

/**
 * Asks how she is. `'old'`: the version that runs does not know the question, and says so. `undefined`:
 * no answer, as when she just stopped.
 */
async function askStatus(socketPath: string): Promise<Record<string, unknown> | 'old' | undefined> {
  const reply = await exchange(socketPath, { type: 'status' })
  if (reply?.ok === true)
    return reply
  return reply?.ok === false && reply.reason === 'invalid' ? 'old' : undefined
}

/** The parts of her work that run now. `undefined`: she does not answer. */
export async function partsUp(socketPath: string): Promise<string[] | undefined> {
  const status = await askStatus(socketPath)
  // A version before `status` says it under its old name. A rollback can start one.
  const reply = status === 'old' ? await askControl(socketPath, { type: 'moved-status' }) : status
  const parts = reply?.parts ?? reply?.moved
  return Array.isArray(parts) ? parts.map(String) : undefined
}

const pattern = (text: string): string => text.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&')

/** `pgrep` exits with 0 when it finds, and with 1 when it does not. Anything else decides nothing. */
async function processRuns(machine: Machine, args: string[]): Promise<boolean> {
  const { status } = await machine.run('/usr/bin/pgrep', args)
  if (status === 0)
    return true
  if (status === 1)
    return false
  throw new BusyError('查不到正在跑的进程')
}

/** The checks that need nothing from AIRI. */
export async function checkOutside(machine: Machine, paths: QuietPaths): Promise<void> {
  if (await processRuns(machine, ['-f', '(^|/)natsume-play([[:space:]]|$)']))
    throw new BusyError('她正在说话')
  if (await processRuns(machine, ['-ix', 'osu!?']))
    throw new BusyError('osu! 开着')

  const marker = join(paths.raycastDir, 'cli.pid')
  const stats = await lstatOrUndefined(marker)
  if (stats) {
    const text = stats.isFile() && stats.size <= 32 ? (await readFile(marker, 'utf8')).trim() : ''
    if (!/^[1-9]\d{0,8}$/.test(text))
      throw new BusyError('认不出 Raycast 扩展的开发标记')
    if (machine.isPidAlive(Number(text)))
      throw new BusyError('Raycast 扩展正开着开发模式')
  }
  if (await processRuns(machine, ['-f', '/extensions/natsume/ask-natsume[.]js([[:space:]]|$)']))
    throw new BusyError('Raycast 里正在问夏目')
  const raycastData = join(paths.home, 'Library', 'Application Support', 'com.raycast.macos')
  for (const path of [
    'extensions/natsume/ask.lock',
    'extensions/natsume/support/ask.lock',
    'extensions/natsume/Support/ask.lock',
    'extensions/natsume/Support/ask.lock.d',
    'Extensions/natsume/ask.lock',
    'Extension Support/natsume/ask.lock',
    'extension-support/natsume/ask.lock',
  ]) {
    if (await lstatOrUndefined(join(raycastData, path)))
      throw new BusyError('Raycast 里正在问夏目')
  }

  const front = await machine.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'ObjC.import("AppKit"); const a=$.NSWorkspace.sharedWorkspace.frontmostApplication; const s=ObjC.unwrap(a.bundleIdentifier); (s && !/airi|raycast|zoom|facetime|teams|tencentmeet|webex|obs-studio|\\.osu/i.test(s))?"clear":"hold"'])
  if (front.status !== 0 || front.stdout.trim() !== 'clear')
    throw new BusyError('前台是 AIRI、Raycast、会议或录屏应用，或认不出是什么')
}

const askToQuitByHand = '确认没在用之后，可以自己退出 AIRI 再运行一次'

async function socketInode(machine: Machine, socketPath: string): Promise<number> {
  const info = await lstat(socketPath).catch(() => undefined)
  if (!info?.isSocket() || info.uid !== machine.uid || (info.mode & 0o077) !== 0)
    throw new BusyError(`扩展的控制口不在或权限不对，没法确认她闲着。${askToQuitByHand}`)
  return info.ino
}

/** The process id of the AIRI that uses this profile. */
export async function airiPid(machine: Machine, paths: Pick<QuietPaths, 'userData' | 'appBundle'>): Promise<number> {
  const lock = await readlink(join(paths.userData, 'SingletonLock')).catch(() => '')
  const pid = Number(lock.slice(lock.lastIndexOf('-') + 1))
  if (lock && Number.isInteger(pid) && pid > 0 && machine.isPidAlive(pid))
    return pid
  const found = await machine.run('/usr/bin/pgrep', ['-f', `^${pattern(paths.appBundle)}/Contents/MacOS/[Aa][Ii][Rr][Ii]([[:space:]]|$)`])
  if (found.status !== 0 || !/^\d+$/.test(found.stdout.trim()))
    throw new BusyError(`认不出这个用户数据目录的 AIRI 进程。${askToQuitByHand}`)
  return Number(found.stdout.trim())
}

/** The process id of the AIRI of this profile, which the control socket must belong to. */
async function requireOwnSocket(machine: Machine, paths: QuietPaths): Promise<number> {
  const pid = await airiPid(machine, paths)
  const list = await machine.run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid), '-U', '-Fn'])
  if (list.status !== 0 || !list.stdout.split('\n').includes(`n${paths.socketPath}`))
    throw new BusyError(`控制口不属于这个 AIRI。${askToQuitByHand}`)
  return pid
}

async function requireChatIdle(paths: QuietPaths): Promise<void> {
  const reply = await askControl(paths.socketPath, { type: 'airi-state' })
  if (!['idle', 'no-session', 'no-model'].includes(String(reply?.state)))
    throw new BusyError(`聊天还在回答，或问不到它的状态。${askToQuitByHand}`)
}

/** Throws when she is busy or does not say. `true`: the version that runs is too old to be asked this way. */
async function requireFree(paths: QuietPaths): Promise<boolean> {
  const status = await askStatus(paths.socketPath)
  if (status === 'old')
    return true
  if (!status)
    throw new BusyError(`扩展没有回话（可能刚好停了），没法确认她闲着。${askToQuitByHand}`)
  const words = [status.dictating, status.mic, status.speaking, status.meeting, status.game]
  if (words.includes(true))
    throw new BusyError('你在听写或说话，或在开会、打游戏')
  // A word is left out while the part that sees it does not run.
  if (words.some(word => typeof word !== 'boolean'))
    throw new BusyError(`扩展没有报告麦克风和会议状态。${askToQuitByHand}`)
  return false
}

async function requireListenTaken(paths: QuietPaths): Promise<void> {
  const reply = await askControl(paths.socketPath, { type: 'moved-status' })
  if (!Array.isArray(reply?.moved) || !reply.moved.includes('listen'))
    throw new BusyError(`扩展没有接管听写，没法确认麦克风没在用。${askToQuitByHand}`)
}

/**
 * Only for a version before `status`: it tells only a subscriber whether the microphone is in use, and
 * whether there is a meeting or a game. `then` runs while the connection is still open. It can go, with
 * `requireListenTaken` and `moved-status`, when no Mac runs such a version and none is rolled back to.
 */
async function whileSubscribed(machine: Machine, paths: QuietPaths, then: (stillFree: () => boolean) => Promise<void>): Promise<void> {
  let heardListen = false
  let heardDesk = false
  let occupied = false
  let failed = false
  let closing = false
  let buffer = ''
  const stream = createConnection(paths.socketPath)
  stream.setEncoding('utf8')
  stream.on('error', () => { failed = true })
  stream.on('close', () => { failed ||= !closing })
  stream.once('connect', () => stream.write('{"v":1,"type":"subscribe"}\n'))
  stream.on('data', (data) => {
    buffer += data
    if (buffer.length > REPLY_LIMIT) {
      failed = true
      return
    }
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      // The text of these events is not decoded.
      if (/^\{"v":1,"event":"(?:speaking|turn|command|react|reload)"/.test(line)) {
        occupied = true
        continue
      }
      if (line.startsWith('{"v":1,"event":') && !/^\{"v":1,"event":"(?:listen|state)"/.test(line))
        continue
      try {
        const event = JSON.parse(line) as Record<string, unknown>
        if (event.v !== 1 || event.ok === false) {
          failed = true
        }
        else if (event.event === 'listen') {
          heardListen = true
          occupied ||= event.busy !== false || event.mic !== false || event.phase !== 'idle'
        }
        else if (event.event === 'state') {
          heardDesk ||= typeof event.meeting === 'boolean' && typeof event.game === 'boolean'
          occupied ||= event.meeting === true || event.game === true
        }
      }
      catch {
        failed = true
      }
    }
  })
  try {
    const stillFree = (): boolean => !occupied && !failed && !stream.destroyed && buffer.length === 0
    const limit = machine.now() + SUBSCRIBE_MS
    while ((!heardListen || !heardDesk || buffer.length > 0) && !occupied && !failed && machine.now() < limit)
      await machine.sleep(8)
    if (!stillFree())
      throw new BusyError('你在听写或说话，或在开会、打游戏')
    if (!heardListen || !heardDesk)
      throw new BusyError(`扩展没有报告麦克风和会议状态。${askToQuitByHand}`)
    await then(stillFree)
  }
  finally {
    closing = true
    stream.destroy()
  }
}

/**
 * The quick check before anything is copied. `true`: the version that runs is before `status`. Nothing when AIRI
 * is closed: no version runs.
 */
export async function checkQuiet(machine: Machine, paths: QuietPaths, running: boolean): Promise<boolean | undefined> {
  await checkOutside(machine, paths)
  if (!running)
    return
  await socketInode(machine, paths.socketPath)
  await requireOwnSocket(machine, paths)
  await requireChatIdle(paths)
  const old = await requireFree(paths)
  if (old)
    await requireListenTaken(paths)
  return old
}

/** Watches for a while, then asks the AIRI of this profile to quit. It does not move the focus. */
export async function quitWhenQuiet(machine: Machine, paths: QuietPaths): Promise<void> {
  const old = await checkQuiet(machine, paths, true)
  const inode = await socketInode(machine, paths.socketPath)
  const sameSocket = async (): Promise<void> => {
    if (await socketInode(machine, paths.socketPath) !== inode)
      throw new BusyError('扩展在等待的时候重启了')
  }
  const deadline = machine.now() + OBSERVE_MS
  let nextAsk = machine.now() + ASK_EVERY_MS
  while (machine.now() < deadline) {
    await machine.sleep(LOOK_MS)
    if (await processRuns(machine, ['-f', '(^|/)natsume-play([[:space:]]|$)']))
      throw new BusyError('她正在说话')
    if (machine.now() >= nextAsk) {
      await checkOutside(machine, paths)
      await sameSocket()
      await requireChatIdle(paths)
      if (!old)
        await requireFree(paths)
      nextAsk = machine.now() + ASK_EVERY_MS
    }
  }
  await checkOutside(machine, paths)
  await requireChatIdle(paths)
  if (old)
    await requireListenTaken(paths)
  const pid = await requireOwnSocket(machine, paths)
  await sameSocket()
  const lastLook = async (): Promise<void> => {
    await requireChatIdle(paths)
    await checkOutside(machine, paths)
    await sameSocket()
  }
  const askToQuit = async (): Promise<void> => {
    const script = `ObjC.import("AppKit"); const a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(${pid}); (!a.isNil() && ObjC.unwrap(a.bundleIdentifier)==="ai.moeru.airi" && ObjC.unwrap(a.bundleURL.path)===${JSON.stringify(paths.appBundle)} && a.terminate) ? "requested" : "held"`
    const result = await machine.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script])
    if (result.status !== 0 || result.stdout.trim() !== 'requested')
      throw new InstallError('没能请 AIRI 退出。请看看它是不是还开着；这次没有改任何文件。')
  }
  if (old) {
    await whileSubscribed(machine, paths, async (stillFree) => {
      await lastLook()
      if (!stillFree())
        throw new BusyError('刚刚有了新的动静')
      await askToQuit()
    })
    return
  }
  await lastLook()
  // Asked last, right before the request to quit.
  if (await requireFree(paths))
    throw new BusyError('扩展在等待的时候重启了')
  await askToQuit()
}

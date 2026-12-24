/**
 * The log that osu!lazer writes (`<start>.runtime.log`): the lines that tell which map is selected and which
 * screen is entered or left, and the reader that follows the newest file. The port of `O.parseLine` and of
 * `readLog` of `watch/osu.lua`.
 *
 * The name of a map becomes a number here and goes no further.
 */
import { Buffer } from 'node:buffer'
import { closeSync, openSync, readdirSync, readSync, statSync, watch } from 'node:fs'
import { join } from 'node:path'

export type OsuLine
  /** `at`: seconds, only good to compare two lines (the log is in UTC). */
  = | { ev: 'map', at: number, map: number }
    | { ev: 'enter' | 'exit', at: number, screen: string, id: string }

/** A number that says "the same text as before". */
export function hashOf(text: string): number {
  let hash = 5381
  for (let i = 0; i < text.length; i += 1)
    hash = (hash * 33 + text.charCodeAt(i)) % 4_294_967_296
  return hash
}

const LINE = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d) \[[a-z]+\]: (.*)$/i
const MAP = /^Game-wide working beatmap updated to (.+)$/
const SCREEN = /(\w+)#\d+\(depth:\d+\) (entered|exit from) ([\w+]+)#(\d+)/

/** `undefined` for every other line, also for the screens of the background. */
export function parseOsuLine(line: string): OsuLine | undefined {
  const parts = LINE.exec(line.replace(/\r$/, ''))
  if (!parts)
    return undefined
  const [, year, month, day, hour, minute, second, rest] = parts
  const at = Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)) / 1000
  const map = MAP.exec(rest!)
  if (map)
    return { ev: 'map', at, map: hashOf(map[1]!) }
  const screen = SCREEN.exec(rest!)
  if (!screen || screen[1]!.startsWith('Background'))
    return undefined
  return { ev: screen[2] === 'entered' ? 'enter' : 'exit', at, screen: screen[3]!, id: `${screen[3]}#${screen[4]}` }
}

/** At most this much is read in one go. What is older is passed over. */
const MAX_READ = 1 << 20
const NEWEST = /^(\d+)\.runtime\.log$/

export interface OsuTail {
  /** Looks at the folder again, for a file that came without a notification, or a folder that was not there. */
  poke: () => void
  close: () => void
}

/**
 * Follows the newest log in `dir`, by the notifications of the file system only. Lines that are in the file at
 * the start are not read. A file that comes later is read from its beginning.
 */
export function watchOsuLog(dir: string, onLine: (line: OsuLine) => void): OsuTail {
  let file: string | undefined
  let offset = 0
  let rest = Buffer.alloc(0)
  let folder: ReturnType<typeof watch> | undefined
  let follower: ReturnType<typeof watch> | undefined
  let closed = false

  const newest = (): string | undefined => {
    let best: string | undefined
    let time = -1
    for (const name of readdirSync(dir)) {
      const found = NEWEST.exec(name)
      if (found && Number(found[1]) > time) {
        time = Number(found[1])
        best = join(dir, name)
      }
    }
    return best
  }

  const follow = (path: string): void => {
    follower?.close()
    follower = undefined
    try {
      follower = watch(path, () => read())
      follower.on('error', () => {})
    }
    catch {
      // The notification of the folder is left.
    }
  }

  function read(): void {
    if (closed || !folder)
      return
    try {
      const latest = newest()
      if (latest === undefined)
        return
      if (latest !== file) {
        file = latest
        offset = 0
        rest = Buffer.alloc(0)
        follow(latest)
      }
      const size = statSync(file).size
      if (size < offset) {
        offset = 0
        rest = Buffer.alloc(0)
      }
      if (size === offset)
        return
      if (size - offset > MAX_READ) {
        offset = size - MAX_READ
        rest = Buffer.alloc(0)
      }
      const chunk = Buffer.alloc(size - offset)
      const handle = openSync(file, 'r')
      let got: number
      try {
        got = readSync(handle, chunk, 0, chunk.length, offset)
      }
      finally {
        closeSync(handle)
      }
      offset += got
      // Split on bytes: a read can end in the middle of a character.
      let data = Buffer.concat([rest, chunk.subarray(0, got)])
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10)) {
        const parsed = parseOsuLine(data.toString('utf8', 0, end))
        data = data.subarray(end + 1)
        if (parsed)
          onLine(parsed)
      }
      rest = data.length > MAX_READ ? Buffer.alloc(0) : Buffer.from(data)
    }
    catch {
      // The file went away while it was read. The next notification looks again.
    }
  }

  /** Watches the folder. What is in the newest file now is old. */
  const attach = (): void => {
    try {
      folder = watch(dir, () => read())
      folder.on('error', () => {
        folder?.close()
        folder = undefined
      })
      file = newest()
      if (file !== undefined) {
        offset = statSync(file).size
        follow(file)
      }
    }
    catch {
      // osu! is not installed, or has not run yet.
      folder?.close()
      folder = undefined
    }
  }

  attach()
  return {
    poke() {
      if (closed)
        return
      if (folder)
        read()
      else
        attach()
    },
    close() {
      closed = true
      folder?.close()
      follower?.close()
    },
  }
}

/**
 * The voice bank (`voicebank.lua`): after recognition a recording moves here with the words the engine heard,
 * to compare engines with later. It stays on this machine. It has a fixed room; the longest unused go first,
 * and the recordings of your own reading (`pin`) stay. The format of `index.json` is the one of Hammerspoon,
 * so each can take it back.
 */
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface VoiceBankConfig {
  on: boolean
  /** `~/Library/Caches/zhimo-natsume/asr/语音库`. */
  dir: string
  max: number
  maxMB: number
}

export const VOICE_BANK_LIMITS = { max: 300, maxMB: 100 }

export interface BankItem {
  id?: string
  file: string
  mode?: string
  text?: string
  engine?: string
  error?: string
  ref?: string
  pin?: boolean
  t?: string
  /** The last use, in seconds. */
  last?: number
  bytes?: number
}

export interface BankMeta {
  mode?: string
  text?: string
  engine?: string
  error?: string
}

/** The file operations. Each throws with the `code` of Node. */
export interface BankFs {
  read: (path: string) => string
  write: (path: string, text: string) => void
  rename: (from: string, to: string) => void
  remove: (path: string) => void
  /** The size of a file that can be read. */
  size: (path: string) => number
  isFile: (path: string) => boolean
  exists: (path: string) => boolean
  list: (dir: string) => string[]
  mkdir: (dir: string) => void
}

export const nodeBankFs: BankFs = {
  read: path => readFileSync(path, 'utf8'),
  write: (path, text) => writeFileSync(path, text),
  rename: renameSync,
  remove: unlinkSync,
  size(path) {
    const file = openSync(path, 'r')
    try {
      return fstatSync(file).size
    }
    finally {
      closeSync(file)
    }
  },
  isFile: path => statSync(path).isFile(),
  exists: existsSync,
  list: dir => readdirSync(dir),
  mkdir: dir => void mkdirSync(dir, { recursive: true }),
}

export interface VoiceBankDeps {
  config: () => VoiceBankConfig
  /** Seconds since 1970. */
  now: () => number
  alert: (text: string) => void
  /** Counts only. */
  log: (event: string, fields: Record<string, unknown>) => void
  fs?: BankFs
}

interface Index {
  items: BankItem[]
}

type Read = { index: Index, names: Set<string> } | { reason: string }

const isMissing = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'ENOENT'
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

function checkRecords(items: readonly unknown[]): { names: Set<string>, problems: string[] } {
  const names = new Set<string>()
  const problems: string[] = []
  items.forEach((item, at) => {
    let reason: string | undefined
    if (!isObject(item)) {
      reason = '格式错误'
    }
    else if (typeof item.file !== 'string') {
      reason = '缺少有效的 file 文件名'
    }
    else if (!/^[^/]+\.wav$/.test(item.file.toLowerCase())) {
      reason = `需要单个 .wav 文件名：${item.file}`
    }
    else {
      if (names.has(item.file))
        reason = `文件名重复：${item.file}`
      else if (item.last !== undefined && typeof item.last !== 'number')
        reason = '的 last 需要是数字'
      names.add(item.file)
    }
    if (reason)
      problems.push(`第 ${at + 1} 条记录${reason}`)
  })
  return { names, problems }
}

const two = (value: number): string => String(value).padStart(2, '0')

/** `20261104-093000-125` for the file, `2026-11-04 09:30:00` for the record, in local time. */
function stamps(seconds: number): { id: string, t: string } {
  const date = new Date(Math.floor(seconds) * 1000)
  const day = [String(date.getFullYear()), two(date.getMonth() + 1), two(date.getDate())]
  const time = [two(date.getHours()), two(date.getMinutes()), two(date.getSeconds())]
  const millis = String(Math.floor((seconds % 1) * 1000)).padStart(3, '0')
  return { id: `${day.join('')}-${time.join('')}-${millis}`, t: `${day.join('-')} ${time.join(':')}` }
}

export function createVoiceBank({ config, now, alert, log, fs = nodeBankFs }: VoiceBankDeps) {
  let warnedPath: string | undefined
  /** A removal failed: it is tried again before the next recording comes in. */
  let retryCleanup = false

  const indexPath = (): string => join(config().dir, 'index.json')
  const fileOf = (name: string): string => join(config().dir, name)

  function quietly(work: () => void): void {
    try {
      work()
    }
    catch {}
  }

  /** An index that may not be complete is left as it is: a sample could be taken for a stray file. */
  function readIndex(): Read {
    let text: string
    try {
      text = fs.read(indexPath())
    }
    catch (error) {
      // A new bank. Another failure must not count as an empty one.
      return isMissing(error) ? { index: { items: [] }, names: new Set() } : { reason: '无法读取索引' }
    }
    let value: unknown
    try {
      value = JSON.parse(text)
    }
    catch {
      value = undefined
    }
    if (!isObject(value) || !isObject(value.items))
      return { reason: '索引缺少有效的 items 列表' }
    let items = value.items as unknown
    if (!Array.isArray(items)) {
      // Hammerspoon can write an empty list as `{}`.
      const keys = Object.keys(items as object).sort()
      if (keys.length > 0)
        return { reason: `items 中的序号无效：${keys.join('、')}` }
      items = []
    }
    const { names, problems } = checkRecords(items as unknown[])
    if (problems.length > 0)
      return { reason: problems.join('；') }
    return { index: { ...value, items: items as BankItem[] }, names }
  }

  /** Says once per index why nothing is collected. */
  function readForCollection(): Read {
    const read = readIndex()
    const path = indexPath()
    if ('index' in read) {
      warnedPath = undefined
    }
    else if (warnedPath !== path) {
      alert(`夏目：语音库暂停收录，${read.reason}。\n请修复或从备份恢复 ${path}，下一次录音会自动重试。`)
      warnedPath = path
    }
    return read
  }

  function load(): Index {
    const read = readIndex()
    return 'index' in read ? read.index : { items: [] }
  }

  function save(index: Index): boolean {
    const temporary = `${indexPath()}.tmp`
    try {
      fs.write(temporary, JSON.stringify(index, null, 2))
      fs.rename(temporary, indexPath())
      return true
    }
    catch {
      quietly(() => fs.remove(temporary))
      return false
    }
  }

  /** What stays and what goes. No file is touched before the index is written. */
  function plan(index: Index): { remove: string[], missing: number, resized: boolean } | undefined {
    const live: BankItem[] = []
    const keep: BankItem[] = []
    const remove: string[] = []
    let total = 0
    let missing = 0
    let resized = false
    for (const item of index.items) {
      let bytes: number
      try {
        bytes = fs.size(fileOf(item.file))
      }
      catch (error) {
        if (!isMissing(error))
          return undefined
        missing++
        continue
      }
      resized ||= bytes !== item.bytes
      item.bytes = bytes
      if (item.pin) {
        keep.push(item)
      }
      else {
        total += bytes
        live.push(item)
      }
    }
    live.sort((a, b) => (a.last ?? 0) - (b.last ?? 0))
    const { max, maxMB } = config()
    live.forEach((item, at) => {
      if (live.length - at > max || total > maxMB * 1048576) {
        total -= item.bytes!
        remove.push(item.file)
      }
      else {
        keep.push(item)
      }
    })
    index.items = keep
    return { remove, missing, resized }
  }

  function cleanup(files: readonly string[]): boolean {
    let failed = 0
    for (const name of files) {
      try {
        fs.remove(fileOf(name))
      }
      catch (error) {
        if (!isMissing(error))
          failed++
      }
    }
    retryCleanup = failed > 0
    if (retryCleanup)
      log('voicebank.remove_failed', { count: failed })
    return !retryCleanup
  }

  /** How many went, or nothing when the index could not be written. */
  function trim(index: Index): number | undefined {
    const planned = plan(index)
    if (!planned || !save(index))
      return undefined
    cleanup(planned.remove)
    return planned.remove.length
  }

  /** WAV files that are in the folder but not in the index. Your own reading counts as pinned at once. */
  function strays(index: Index, names: Set<string>): string[] {
    const stray: string[] = []
    for (const name of fs.list(config().dir)) {
      if (names.has(name) || !name.toLowerCase().endsWith('.wav') || !fs.isFile(fileOf(name)))
        continue
      if (name.startsWith('真声-'))
        index.items.push({ id: name.slice(0, -4), file: name, mode: '真声', pin: true })
      else
        stray.push(name)
    }
    return stray
  }

  /** At the start: finds what was moved but not written down, or dropped from the index but not removed. */
  function reconcile(): boolean {
    if (!fs.exists(config().dir))
      return true
    retryCleanup = true
    const read = readForCollection()
    if (!('index' in read))
      return false
    const { index, names } = read
    let stray: string[]
    try {
      stray = strays(index, names)
    }
    catch {
      return false
    }
    const planned = plan(index)
    if (!planned)
      return false
    const { remove, missing, resized } = planned
    if ((remove.length > 0 || missing > 0 || resized) && !save(index))
      return false
    if (missing > 0 || stray.length > 0)
      log('voicebank.reconciled', { missing, stray: stray.length })
    return cleanup([...remove, ...stray])
  }

  /**
   * Takes a recording: the bank moves it, or it is removed when the bank is off or cannot take it. Either way
   * the caller does not remove it.
   */
  function take(file: string | undefined, meta: BankMeta = {}): boolean {
    if (!file || !fs.exists(file))
      return false
    const drop = (): false => {
      quietly(() => fs.remove(file))
      return false
    }
    const { on, dir } = config()
    if (!on)
      return drop()
    quietly(() => fs.mkdir(dir))
    if (retryCleanup && !reconcile())
      return drop()
    const read = readForCollection()
    if (!('index' in read))
      return drop()
    const { index, names } = read
    const seconds = now()
    const stamp = stamps(seconds)
    let id = stamp.id
    for (let count = 2; names.has(`${id}.wav`) || fs.exists(fileOf(`${id}.wav`)); count++)
      id = `${stamp.id}-${count}`
    const name = `${id}.wav`
    try {
      fs.rename(file, fileOf(name))
    }
    catch {
      return drop()
    }
    const { mode, text, engine, error } = meta
    index.items.push({ id, file: name, mode, text, engine, error, t: stamp.t, last: seconds })
    if (trim(index) === undefined) {
      log('voicebank.commit_failed', { count: 1 })
      cleanup([name])
      return false
    }
    return true
  }

  /** A recording was used: it is not the next to go. */
  function touch(id: string): boolean {
    const index = load()
    const item = index.items.find(one => one.id === id)
    if (!item)
      return false
    item.last = now()
    return save(index)
  }

  return { load, take, touch, trim, reconcile }
}

export type VoiceBank = ReturnType<typeof createVoiceBank>

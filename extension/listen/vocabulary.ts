/**
 * The vocabulary that the user can change (`natsume-listen/vocab.lua`): other names of applications,
 * shortcuts, wake words, the words for "yes", and the preferences for the model. The file has Chinese
 * keys, and it is written in the same form, so that Hammerspoon can read it again.
 *
 * Which files these are is decided by the caller. The list of installed applications is not here: it came
 * from the launcher.
 */
import type { Pinyin } from './pinyin'

import { isRecord, lowerAscii, squash, trimSpace } from './text'

export interface VocabularyFiles {
  /** Nothing when there is no file. */
  read: (path: string) => string | undefined
  /** It replaces the file in one step, or it throws and leaves the file as it was. */
  write: (path: string, text: string) => void
}

export interface ShortcutDoes {
  url?: string
  file?: string
  shortcuts?: string
  launcher?: string
  natsume?: string
}

export interface Shortcut {
  say: string
  do: ShortcutDoes
  reply?: string
}

export interface ConfirmWords {
  yes: string[]
  decline: string[]
  whenDangerous: string[]
}

export interface ModelPreferences {
  preference?: string
  saveTo?: string
  presets?: unknown[]
}

export interface VocabularyData {
  apps: Record<string, unknown>
  shortcuts: unknown[]
  llm?: ModelPreferences
  wakeWords?: unknown[]
  wakeWordReadings?: Record<string, unknown>
  confirmation?: Record<string, unknown>
}

export type ReplaceSection = 'apps' | 'shortcuts' | 'wakeWords' | 'confirmation' | 'presets' | 'preference' | 'saveTo'
export type WriteResult = { ok: true } | { ok: false, why: string }

const DISK_KEYS = { description: '说明', apps: '应用', shortcuts: '快捷指令', llm: '大模型', wakeWords: '唤醒词', wakeWordReadings: '唤醒词念法', confirmation: '确认' }
const CONFIRM_KEYS = { yes: '好', decline: '不要', whenDangerous: '危险时' }
const LLM_KEYS = { preference: '偏好', saveTo: '保存到', presets: '预设' }
const PRESET_KEYS = { say: '说', hint: '提示' }
const SHORTCUT_KEYS = { say: '说', do: '做', reply: '回话' }
const ACTION_KEYS = { url: '网址', file: '文件', shortcuts: '快捷指令', launcher: '启动器', natsume: '夏目' }

export const NOTE = '这是夏目语音输入的词表，可以直接改，保存就生效。「应用」：每个应用后面写它常被听成的说法，例如 "PyCharm": ["编辑样例"]。'
  + '「快捷指令」：{"说": "打开课表", "做": {"网址": "https://..."}, "回话": "课表打开了。"}；'
  + '「做」可以是 网址 / 文件 / 快捷指令（快捷指令 App 里的名字）/ 启动器（填进去的话）/ 夏目（bigger smaller top desktop mute unmute hide show）。'
  + '「唤醒词」：不按键叫一声就进启动器的命令列表，例如 ["助理", "natsume"]。'
  + '「唤醒词念法」：叫了她、识别出来写成别的样子的（读音也对不上的才要写；同音字按读音就认得），例如 {"助理": ["助力"]}。'
  + '「大模型」（按住右 ⌘ 问 DeepSeek）：「偏好」每次都带上；「保存到」是卡片上按 ⌘S 存记录的文件夹；「预设」里 {"说": "润色", "提示": "..."}，说的话以「说」开头就把「提示」加进去。'
  + '「确认」：夏目把拿不准的命令填进启动器等你回车时，说「好」里的话就是回车、「不要」里的就收起；结束进程这类收不回的只认「危险时」里的。只算整句，第一个写在启动器底栏。'
  + '个人的部分（应用别名、叫她的叫法、问大模型的个人偏好）放在 prefs 分支的 private-vocab.json（格式一样，只写要加的键），读的时候合进来，不写在这里。'

export const DEFAULT_PREFERENCES: Readonly<Required<ModelPreferences>> = {
  preference: '回答用简体中文，短，先给结论。',
  saveTo: '~/Documents/Assistant Notes',
  presets: [
    { say: '润色', hint: '改得通顺自然，不改意思，不加新内容。' },
    { say: '翻成英文', hint: '翻成自然的英文，保留专有名词。' },
    { say: '翻成中文', hint: '翻成自然的简体中文，保留专有名词和代码。' },
    { say: '解释代码', hint: '用中文逐段解释这段代码在做什么，最后一句说有什么要注意的。' },
  ],
}

const DEFAULT_WAKE_WORDS = ['夏目', 'natsume']

const DEFAULT_CONFIRM: Readonly<ConfirmWords> = {
  yes: ['确定', '好', '好的', '行', '可以', '执行', '执行吧', '就这个', '就是这个', '对', '对的', '是', '是的', '没错', '去吧', '开吧', '搜吧', 'ok', 'okay', 'yes'],
  decline: ['算了', '不要', '不用', '取消', '不是', '不对', '不行', '别', '别了', '不了', '不要了', '不执行', '别执行', 'no', 'cancel'],
  whenDangerous: ['确定结束', '确定退出', '确定关掉', '确定执行'],
}

/** Only the known keys change their names. All other data is the user's. */
function translate(source: unknown, keys: Record<string, string>, toDisk = false): unknown {
  if (!isRecord(source))
    return source
  const out: Record<string, unknown> = { ...source }
  for (const [inside, onDisk] of Object.entries(keys)) {
    const from = toDisk ? inside : onDisk
    const to = toDisk ? onDisk : inside
    if (source[from] !== undefined) {
      out[to] = source[from]
      delete out[from]
    }
  }
  return out
}

function translateShortcut(value: unknown, toDisk: boolean): unknown {
  const result = translate(value, SHORTCUT_KEYS, toDisk)
  if (isRecord(result)) {
    const action = toDisk ? SHORTCUT_KEYS.do : 'do'
    if (result[action] !== undefined)
      result[action] = translate(result[action], ACTION_KEYS, toDisk)
  }
  return result
}

function decodeDisk(source: unknown): Record<string, unknown> {
  const data = translate(source, DISK_KEYS)
  if (!isRecord(data))
    return {}
  if (data.confirmation !== undefined)
    data.confirmation = translate(data.confirmation, CONFIRM_KEYS)
  const llm = translate(data.llm, LLM_KEYS)
  if (llm !== undefined) {
    if (isRecord(llm) && Array.isArray(llm.presets))
      llm.presets = llm.presets.map(item => translate(item, PRESET_KEYS))
    data.llm = llm
  }
  if (Array.isArray(data.shortcuts))
    data.shortcuts = data.shortcuts.map(item => translateShortcut(item, false))
  return data
}

/**
 * The private file on top of the public one: other names are added, the wake words are replaced, readings
 * are replaced per word, and each preference that it names is replaced. Neither input is changed.
 */
export function mergeVocabulary(publicData: unknown, privateData: unknown): Record<string, unknown> {
  const out = decodeDisk(structuredClone(publicData))
  if (!isRecord(privateData))
    return out
  const own = decodeDisk(structuredClone(privateData))
  if (isRecord(own.apps)) {
    const apps: Record<string, unknown> = isRecord(out.apps) ? out.apps : {}
    for (const [name, list] of Object.entries(own.apps)) {
      if (!Array.isArray(list))
        continue
      const present = apps[name]
      apps[name] = [...new Set<unknown>([...(Array.isArray(present) ? present : []), ...list])]
    }
    out.apps = apps
  }
  if (Array.isArray(own.wakeWords))
    out.wakeWords = own.wakeWords
  if (isRecord(own.wakeWordReadings))
    out.wakeWordReadings = { ...(isRecord(out.wakeWordReadings) ? out.wakeWordReadings : {}), ...own.wakeWordReadings }
  if (isRecord(own.llm))
    out.llm = { ...(isRecord(out.llm) ? out.llm : {}), ...own.llm }
  return out
}

/** Trimmed, without empty ones, and without a second one that differs in case only. */
function uniqueWords(list: readonly unknown[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string')
      continue
    const word = trimSpace(item)
    const key = lowerAscii(word)
    if (word !== '' && !seen.has(key)) {
      seen.add(key)
      out.push(word)
    }
  }
  return out
}

function wakeWordsOf(data: VocabularyData): string[] {
  return uniqueWords(data.wakeWords ?? DEFAULT_WAKE_WORDS)
}

function confirmWordsOf(data: VocabularyData): ConfirmWords {
  const group = (key: keyof ConfirmWords): string[] => {
    const list = data.confirmation?.[key]
    const words = uniqueWords(Array.isArray(list) ? list : DEFAULT_CONFIRM[key])
    return words.length > 0 ? words : [...DEFAULT_CONFIRM[key]]
  }
  return { yes: group('yes'), decline: group('decline'), whenDangerous: group('whenDangerous') }
}

/** The order of `table.sort`: by bytes. */
function byBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b))
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(sortKeys)
  if (!isRecord(value))
    return value
  return Object.fromEntries(Object.keys(value).sort(byBytes).map(key => [key, sortKeys(value[key])]))
}

/** One value on one line. The keys of an object are in byte order, so that two machines write the same. */
function encode(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

function rows(items: string[], indent: string): string[] {
  return items.map((item, index) => `${indent}${item}${index < items.length - 1 ? ',' : ''}`)
}

function namedLists(entries: [string, unknown][]): string[] {
  return rows(entries.map(([name, list]) => `${encode(name)}: [${(Array.isArray(list) ? list : []).map(encode).join(', ')}]`), '    ')
}

/**
 * The file as `vocab.lua` writes it: a fixed order, and only the applications that have another name, by
 * name. So it changes only when a name changed.
 */
export function serializeVocabulary(data: VocabularyData): string {
  const apps = Object.entries(data.apps)
    .filter(([, list]) => Array.isArray(list) && list.length > 0)
    .sort(([a], [b]) => byBytes(a, b))
  const lines = ['{', `  "说明": ${encode(NOTE)},`, '  "应用": {', ...namedLists(apps), '  },']
  lines.push(`  "唤醒词": [${wakeWordsOf(data).map(encode).join(', ')}],`)
  if (data.wakeWordReadings !== undefined) {
    const readings = Object.entries(data.wakeWordReadings).sort(([a], [b]) => byBytes(a, b))
    lines.push('  "唤醒词念法": {', ...namedLists(readings), '  },')
  }
  const confirm = confirmWordsOf(data)
  lines.push('  "确认": {', ...namedLists([['好', confirm.yes], ['不要', confirm.decline], ['危险时', confirm.whenDangerous]]), '  },')
  const llm = data.llm ?? DEFAULT_PREFERENCES
  lines.push(
    '  "大模型": {',
    `    "偏好": ${encode(llm.preference ?? '')},`,
    `    "保存到": ${encode(llm.saveTo ?? DEFAULT_PREFERENCES.saveTo)},`,
    '    "预设": [',
    ...rows((llm.presets ?? []).map(item => encode(translate(item, PRESET_KEYS, true))), '      '),
    '    ]',
    '  },',
    '  "快捷指令": [',
    ...rows(data.shortcuts.map(item => encode(translateShortcut(item, true))), '    '),
    '  ]',
    '}',
  )
  return `${lines.join('\n')}\n`
}

function parseObject(text: string): Record<string, unknown> | undefined {
  try {
    // A `null` in the file counts as a key that is not there, as `hs.json` reads it.
    const value: unknown = JSON.parse(text, (_key, item: unknown) => item === null ? undefined : item)
    return isRecord(value) ? value : undefined
  }
  catch {
    return undefined
  }
}

function isShortcut(value: unknown): value is Shortcut {
  return isRecord(value) && typeof value.say === 'string' && isRecord(value.do)
}

export interface VocabularyOptions {
  files: VocabularyFiles
  /** The file that is read and written. */
  path: string
  /** The public seed in the code tree. */
  seedPath: string
  privatePath?: string
  pinyin: Pinyin
  log?: (event: string) => void
}

export class Vocabulary {
  path: string
  /** Called after the content changed: a write, or a change of the file from outside. */
  onChange: (() => void) | undefined

  private readonly options: VocabularyOptions
  private data: VocabularyData = { apps: {}, shortcuts: [] }
  private diskText: string | undefined
  private aliases = new Map<string, string>()

  constructor(options: VocabularyOptions) {
    this.options = options
    this.path = options.path
  }

  private log(event: string): void {
    this.options.log?.(event)
  }

  /** The private file is merged only over a file that is not the seed: a write would publish it. */
  private privateData(): Record<string, unknown> | undefined {
    const { privatePath, seedPath, files } = this.options
    if (this.path === seedPath || privatePath === undefined)
      return undefined
    const text = files.read(privatePath)
    if (text === undefined)
      return undefined
    const value = parseObject(text)
    if (value === undefined)
      this.log('vocabulary.private.invalid')
    return value
  }

  load(skipUnchanged = false): boolean {
    const text = this.options.files.read(this.path)
    if (text === undefined || (skipUnchanged && text === this.diskText))
      return false
    const value = parseObject(text)
    if (value === undefined) {
      this.log('vocabulary.invalid')
      return false
    }
    const data = mergeVocabulary(value, this.privateData())
    this.adopt({
      apps: isRecord(data.apps) ? data.apps : {},
      shortcuts: Array.isArray(data.shortcuts) ? data.shortcuts : [],
      llm: isRecord(data.llm) ? data.llm : undefined,
      wakeWords: Array.isArray(data.wakeWords) ? data.wakeWords : undefined,
      wakeWordReadings: isRecord(data.wakeWordReadings) ? data.wakeWordReadings : undefined,
      confirmation: isRecord(data.confirmation) ? data.confirmation : undefined,
    }, text)
    return true
  }

  /** The watcher of the file calls this. */
  fileChanged(): void {
    if (this.load(true))
      this.onChange?.()
  }

  private adopt(data: VocabularyData, text: string): void {
    this.data = data
    this.diskText = text
    this.aliases = new Map()
    for (const [name, list] of Object.entries(data.apps)) {
      for (const alias of Array.isArray(list) ? list : []) {
        if (typeof alias === 'string' && alias !== '')
          this.aliases.set(squash(alias), name)
      }
    }
  }

  /** The application that the user means with another name for it. */
  alias(spoken: string): string | undefined {
    return this.aliases.get(squash(spoken))
  }

  shortcuts(): Shortcut[] {
    return this.data.shortcuts.filter(isShortcut)
  }

  /**
   * The shortcut that the whole sentence names. With `fuzz`, also by sound, with and without a leading
   * "open", when one shortcut is nearest.
   */
  shortcut(text: string, fuzz?: number): Shortcut | undefined {
    const whole = squash(text)
    const bare = whole.endsWith('吧') ? whole.slice(0, -1) : whole
    const heard = bare.endsWith('一下') ? bare.slice(0, -2) : bare
    const list: Shortcut[] = []
    for (const item of this.shortcuts()) {
      const say = squash(item.say)
      if (say === '')
        continue
      if (say === heard || say === whole)
        return item
      list.push(item)
    }
    const { pinyin } = this.options
    if (fuzz === undefined || !pinyin.ready)
      return undefined
    const forms = heard.startsWith('打开') ? [heard, heard.slice('打开'.length)] : [heard]
    let best: Shortcut | undefined
    let bestDistance = Number.POSITIVE_INFINITY
    let tie = false
    for (const item of list) {
      for (const form of forms) {
        const { near, distance } = pinyin.near(form, item.say, fuzz)
        if (!near)
          continue
        if (distance < bestDistance) {
          best = item
          bestDistance = distance
          tie = false
        }
        else if (distance === bestDistance && item !== best) {
          tie = true
        }
      }
    }
    return tie ? undefined : best
  }

  wakeWords(): string[] {
    return wakeWordsOf(this.data)
  }

  /** Other ways in which recognition writes a wake word. */
  wakeSpellings(word: string): string[] {
    const wanted = lowerAscii(word)
    const entry = Object.entries(this.data.wakeWordReadings ?? {}).find(([key]) => lowerAscii(key) === wanted)
    const list = entry?.[1]
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string' && item !== '') : []
  }

  confirmWords(): ConfirmWords {
    return confirmWordsOf(this.data)
  }

  llm(): ModelPreferences {
    return this.data.llm ?? DEFAULT_PREFERENCES
  }

  /** The names of the applications in the file, as the settings window shows them. */
  names(): string[] {
    return Object.keys(this.data.apps)
  }

  otherNames(app: string): unknown {
    return this.data.apps[app]
  }

  /** One section, as the settings window saves it. */
  replace(section: ReplaceSection, value: unknown, app?: string): WriteResult {
    const candidate = structuredClone(this.data)
    const table = typeof value === 'object' && value !== null
    if (section === 'apps') {
      if (app === undefined || candidate.apps[app] === undefined)
        return { ok: false, why: '找不到这个应用。' }
      candidate.apps[app] = table ? value : []
    }
    else if (section === 'shortcuts') {
      candidate.shortcuts = Array.isArray(value) ? value : []
    }
    else if (section === 'wakeWords') {
      candidate.wakeWords = Array.isArray(value) ? value : undefined
    }
    else if (section === 'confirmation') {
      candidate.confirmation = isRecord(value) ? value : undefined
    }
    else if (section === 'presets' || section === 'preference' || section === 'saveTo') {
      candidate.llm = { ...(candidate.llm ?? structuredClone(DEFAULT_PREFERENCES)), [section]: value }
    }
    else {
      return { ok: false, why: '没有这一项。' }
    }
    return this.write(candidate)
  }

  private write(candidate: VocabularyData): WriteResult {
    const text = serializeVocabulary(candidate)
    const changed = this.options.files.read(this.path) !== text
    if (changed) {
      try {
        this.options.files.write(this.path, text)
      }
      catch (error) {
        return { ok: false, why: `保存语音词表失败：${error instanceof Error ? error.message : String(error)}` }
      }
    }
    this.adopt(candidate, text)
    if (changed)
      this.onChange?.()
    return { ok: true }
  }
}

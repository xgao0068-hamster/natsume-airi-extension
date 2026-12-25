/**
 * The items of the menu of her head: what each one is called, whether it has a tick, and what it asks for.
 * The port of `natsume-desktop/menuitems.lua` (`decode`, `build`, `openTarget`). The list and its order come
 * from `context-menu.json`, which Hammerspoon and the extension read alike. The extension never writes it.
 *
 * A name and a command of your own can hold a path, so neither is ever logged.
 */
import type { Tier } from '../settings/apply'

export interface MenuEntry { id: string, name: string, checked: boolean }
export type MenuRow = MenuEntry | { sep: true }

/** An entry of your own in the file: it runs `command`. */
export interface CustomEntry { name: string, command: string }
export type FileEntry = string | CustomEntry

export interface MenuState {
  muted: boolean
  hidden: boolean
  studying: boolean
  /** The step of "how much she says" that the switches fit. */
  tier: string
  /** "Always listening", while the extension hears you. Absent: only Hammerspoon knows. */
  wake?: boolean
}

/** `M.DEFAULT`: the list when there is no file, or it cannot be read. */
export const DEFAULT_ENTRIES: readonly string[] = ['bigger', 'smaller', 'mute', 'hide', 'tea', 'study', 'wake', 'edge', 'settings', 'quit', '-', 'mode:quiet', 'mode:normal', 'mode:more']

/** The names of the file, and the one before the rename. They are beside the settings. */
export const MENU_FILES = ['context-menu.json', '右键菜单.json'] // rename:keep-legacy

export const TIER_NAMES: Readonly<Record<Tier, string>> = Object.freeze({ quiet: '少说点', normal: '平常', more: '多陪' })

export const STUDY_MINUTES = 25

const MAX_ITEMS = 32
const MAX_ID = 1000
const MAX_NAME = 120
const MAX_FILE = 100_000

const trim = (value: unknown): string => typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''

const clip = (text: string, chars: number): string => Array.from(text).slice(0, chars).join('')

/** `M.decode`: the list of the file. `undefined`: nothing can be taken from it. */
export function decodeEntries(text: string | undefined): FileEntry[] | undefined {
  if (text === undefined || text.length > MAX_FILE)
    return undefined
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return undefined
  }
  const list = (value as Record<string, unknown> | null)?.['菜单'] // rename:keep-legacy
  if (!Array.isArray(list))
    return undefined
  return list.flatMap((item): FileEntry[] => {
    if (typeof item === 'object' && item !== null) {
      const own = item as Record<string, unknown>
      return [{ name: trim(own['名字'] ?? own.name), command: trim(own['命令'] ?? own.cmd ?? own.command) }] // rename:keep-legacy
    }
    return typeof item === 'string' ? [item] : []
  })
}

/** The command that a name of an item stands for, when it is written as one. */
const ALIASES: Readonly<Record<string, string>> = {
  'unmute': 'mute',
  'study:25': 'study',
  'studyStop': 'study',
  'wake:on': 'wake',
  'wake:off': 'wake',
  'desktop': 'top',
  'show': 'hide',
  'edge:on': 'edge',
  'edge:off': 'edge',
}

const entry = (id: string, name: string, checked = false): MenuEntry => ({ id, name, checked })

/**
 * Each item that is built in, by its name in the file. `ids`: every command that it can send. `entry`: how it
 * shows now. Without `entry`, or when it gives nothing, only Hammerspoon knows its state, and it is taken as
 * Hammerspoon shows it.
 */
const CATALOG: Readonly<Record<string, { ids: readonly string[], entry?: (state: MenuState) => MenuEntry | undefined }>> = {
  'bigger': { ids: ['bigger'], entry: () => entry('bigger', '变大') },
  'smaller': { ids: ['smaller'], entry: () => entry('smaller', '变小') },
  'reset': { ids: ['reset'], entry: () => entry('reset', '回原来大小') },
  'mute': { ids: ['mute', 'unmute'], entry: s => s.muted ? entry('unmute', '出声') : entry('mute', '静音') },
  'hide': { ids: ['hide', 'show'], entry: s => s.hidden ? entry('show', '显示') : entry('hide', '显示', true) },
  'top': { ids: ['top', 'desktop'] },
  'chat': { ids: ['chat'], entry: () => entry('chat', '聊天') },
  'edge': { ids: ['edge:on', 'edge:off'] },
  'tea': { ids: ['tea'], entry: () => entry('tea', '喝茶') },
  'study': { ids: [`study:${STUDY_MINUTES}`, 'studyStop'], entry: s => s.studying ? entry('studyStop', '结束专注') : entry(`study:${STUDY_MINUTES}`, `专注 ${STUDY_MINUTES} 分钟`) },
  'wake': { ids: ['wake:on', 'wake:off'], entry: s => s.wake === undefined ? undefined : entry(s.wake ? 'wake:off' : 'wake:on', '一直在听', s.wake) },
  'settings': { ids: ['settings'], entry: () => entry('settings', '设置') },
  'quit': { ids: ['quit'] },
  'mode:quiet': { ids: ['mode:quiet'], entry: s => entry('mode:quiet', TIER_NAMES.quiet, s.tier === 'quiet') },
  'mode:normal': { ids: ['mode:normal'], entry: s => entry('mode:normal', TIER_NAMES.normal, s.tier === 'normal') },
  'mode:more': { ids: ['mode:more'], entry: s => entry('mode:more', TIER_NAMES.more, s.tier === 'more') },
}

/** What a command of an item asks for. `undefined`: only Hammerspoon can do it. */
export type MenuAction
  = | { do: 'size', step: -1 | 0 | 1 }
    | { do: 'mute', on: boolean }
    | { do: 'hide', on: boolean }
    | { do: 'chat' }
    | { do: 'settings' }
    | { do: 'tea' }
    /** Without `minutes`: stop. */
    | { do: 'study', minutes?: number }
    | { do: 'tier', tier: Tier }
    | { do: 'wake', on: boolean }
    | { do: 'open', args: string[] }

/** `M.openTarget`, as the arguments of `/usr/bin/open`. `undefined`: there is nothing to open. */
export function openArgs(target: string, home: string): string[] | undefined {
  let text = target.trim()
  if (text === '' || text.startsWith('-'))
    return undefined
  if (/^[a-z][\w+.-]*:/i.test(text))
    return [text]
  if (text.startsWith('~'))
    text = home + text.slice(1)
  const bare = text.replace(/\/+$/, '')
  if (bare.toLowerCase().endsWith('.app'))
    return ['-a', bare]
  return text.includes('/') ? [text] : ['-a', text]
}

/**
 * The one reading of a `natsume.command` here: the menu, and the voice commands of the extension. `home` is
 * only for `open:`.
 */
export function menuAction(command: string, home: string): MenuAction | undefined {
  switch (command) {
    case 'bigger': return { do: 'size', step: 1 }
    case 'smaller': return { do: 'size', step: -1 }
    case 'reset': return { do: 'size', step: 0 }
    case 'mute': return { do: 'mute', on: true }
    case 'unmute': return { do: 'mute', on: false }
    case 'hide': return { do: 'hide', on: true }
    case 'show': return { do: 'hide', on: false }
    case 'chat': return { do: 'chat' }
    case 'settings': return { do: 'settings' }
    case 'tea': return { do: 'tea' }
    case 'studyStop': return { do: 'study' }
    case 'wake:on': return { do: 'wake', on: true }
    case 'wake:off': return { do: 'wake', on: false }
    case 'mode:quiet': return { do: 'tier', tier: 'quiet' }
    case 'mode:normal': return { do: 'tier', tier: 'normal' }
    case 'mode:more': return { do: 'tier', tier: 'more' }
  }
  const study = /^study:(\d{1,4})$/.exec(command)
  if (study)
    return { do: 'study', minutes: Number(study[1]) }
  if (command.startsWith('open:')) {
    const args = openArgs(command.slice(5), home)
    return args && { do: 'open', args }
  }
  return undefined
}

export interface BuildInput {
  entries: readonly FileEntry[] | undefined
  state: MenuState
  /** Whether the extension can carry out this command now. */
  runs: (command: string) => boolean
  /** The menu that Hammerspoon sent, while it runs. */
  sender: readonly MenuRow[]
}

/**
 * `M.build`, with one rule more: an item is shown only when somebody can carry it out. What the extension
 * cannot do itself is shown as Hammerspoon sent it, and without Hammerspoon it is left out.
 */
export function buildMenu({ entries, state, runs, sender }: BuildInput): MenuRow[] {
  const list = entries === undefined || entries.length === 0 ? DEFAULT_ENTRIES : entries
  const theirs = (ids: readonly string[]): MenuEntry | undefined =>
    sender.find((row): row is MenuEntry => 'id' in row && ids.includes(row.id))
  const out: MenuRow[] = []
  const seen = new Set<string>()
  const push = (item: MenuEntry): void => {
    out.push({ id: clip(item.id, MAX_ID), name: clip(item.name, MAX_NAME), checked: item.checked })
  }
  for (const raw of list) {
    if (typeof raw !== 'string') {
      const name = raw.name.trim()
      const command = raw.command.trim()
      if (name === '' || command === '')
        continue
      const item = runs(command) ? entry(command, name) : theirs([command])
      if (item)
        push(item)
      continue
    }
    const key = raw.trim()
    if (key === '-' || key === '—') {
      const last = out.at(-1)
      if (last && !('sep' in last))
        out.push({ sep: true })
      continue
    }
    const name = Object.hasOwn(CATALOG, key) ? key : Object.hasOwn(ALIASES, key) ? ALIASES[key]! : undefined
    if (name === undefined || seen.has(name))
      continue
    seen.add(name)
    const known = CATALOG[name]!
    const made = known.entry?.(state)
    const item = made && runs(made.id) ? made : theirs(known.ids)
    if (item)
      push(item)
  }
  const cut = out.slice(0, MAX_ITEMS)
  while (cut.length > 0 && 'sep' in cut.at(-1)!)
    cut.pop()
  return cut
}

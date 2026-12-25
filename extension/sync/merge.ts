/**
 * The merge of the shared settings files, item by item. It is the rule of
 * `hammerspoon/plugins/natsume-settings/merge_settings.py`: objects are merged key by key; arrays, numbers, and
 * strings are compared as a whole; the same change on both sides is no conflict; a removal against a change is
 * one. `merge.test.ts` runs both on the same examples.
 *
 * `undefined` stands for "this side does not have the key", which no value of JSON is. A key in conflict takes
 * the value of the other side in the result: the branch keeps what was pushed first.
 */
import { isDeepStrictEqual } from 'node:util'

/** The files that are synced, under their names of now. */
export const SYNC_NAMES = ['settings.json', 'voice-vocabulary.json', 'context-menu.json', 'private-vocab.json'] as const

/** The names before the rename. `private-vocab.json` never had another one. */
export const LEGACY_NAMES: Readonly<Record<string, string>> = {
  'settings.json': '设置.json', // rename:keep-legacy
  'voice-vocabulary.json': '语音词表.json', // rename:keep-legacy
  'context-menu.json': '右键菜单.json', // rename:keep-legacy
}

export const ALL_SYNC_FILES: readonly string[] = [...SYNC_NAMES, ...Object.values(LEGACY_NAMES)]

export interface Conflict {
  /** The keys from the top of the file to the item. */
  path: string[]
  mine?: unknown
  theirs?: unknown
}

export type JsonObject = Record<string, unknown>

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export const same = (a: unknown, b: unknown): boolean => isDeepStrictEqual(a, b)

const own = (object: JsonObject, key: string): unknown => Object.hasOwn(object, key) ? object[key] : undefined

export function mergeValue(base: unknown, mine: unknown, theirs: unknown, path: string[], conflicts: Conflict[]): unknown {
  if (same(mine, theirs))
    return mine
  if (same(base, mine))
    return theirs
  if (same(base, theirs))
    return mine
  if (isObject(mine) && isObject(theirs) && (base === undefined || isObject(base))) {
    const before: JsonObject = base ?? {}
    const keys = [...Object.keys(mine), ...Object.keys(theirs).filter(key => !Object.hasOwn(mine, key))]
    const entries: Array<[string, unknown]> = []
    for (const key of keys) {
      const value = mergeValue(own(before, key), own(mine, key), own(theirs, key), [...path, key], conflicts)
      if (value !== undefined)
        entries.push([key, value])
    }
    // `fromEntries` makes own properties, also of a key such as `__proto__`.
    return Object.fromEntries(entries)
  }
  conflicts.push({ path, mine, theirs })
  return theirs
}

export function getAt(value: unknown, path: readonly string[]): unknown {
  let now = value
  for (const key of path) {
    if (!isObject(now))
      return undefined
    now = own(now, key)
  }
  return now
}

/** A copy of `value` with `item` at `path`. `undefined` takes the item out. */
export function setAt(value: unknown, path: readonly string[], item: unknown): unknown {
  const [key, ...rest] = path
  if (key === undefined)
    return item
  const object: JsonObject = isObject(value) ? value : {}
  const child = own(object, key)
  if (item === undefined && rest.length > 0 && !isObject(child))
    return object
  const next = setAt(child, rest, item)
  const entries = Object.entries(object)
  const at = entries.findIndex(([name]) => name === key)
  if (next === undefined) {
    if (at >= 0)
      entries.splice(at, 1)
  }
  else if (at >= 0) {
    entries[at] = [key, next]
  }
  else {
    entries.push([key, next])
  }
  return Object.fromEntries(entries)
}

/** The description of `settings.json` under its old key. */
const OLD_NOTE = '说明' // rename:keep-legacy

const SETTINGS_NAMES: readonly string[] = ['settings.json', LEGACY_NAMES['settings.json']!]

/** As `json.dumps(v, ensure_ascii=False)` of Python: a space after each comma and colon. */
function compact(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(compact).join(', ')}]`
  if (isObject(value))
    return `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${compact(item)}`).join(', ')}}`
  return JSON.stringify(value)
}

/** One key on each line. An array of plain values stays on its line. */
function pretty(value: unknown, indent = 0): string {
  const pad = '  '.repeat(indent)
  const inner = '  '.repeat(indent + 1)
  if (isObject(value)) {
    const rows = Object.entries(value).map(([key, item]) => `${inner}${JSON.stringify(key)}: ${pretty(item, indent + 1)}`)
    return rows.length === 0 ? '{}' : `{\n${rows.join(',\n')}\n${pad}}`
  }
  if (Array.isArray(value)) {
    if (value.every(item => typeof item !== 'object' || item === null))
      return compact(value)
    return `[\n${value.map(item => `${inner}${compact(item)}`).join(',\n')}\n${pad}]`
  }
  return compact(value)
}

/** The text of a file in the shape that its writer uses. */
export function render(name: string, value: unknown): string {
  if (SETTINGS_NAMES.includes(name) && isObject(value)) {
    const note = name === 'settings.json' ? 'description' : OLD_NOTE
    const keys = [...(Object.hasOwn(value, note) ? [note] : []), ...Object.keys(value).filter(key => key !== note)]
    return `{\n${keys.map(key => `  ${JSON.stringify(key)}: ${compact(value[key])}`).join(',\n')}\n}\n`
  }
  return `${pretty(value)}\n`
}

/** The value of a text. An empty text is an empty object. It throws when the text is not JSON. */
export function load(name: string, text: string): unknown {
  if (text.trim() === '')
    return {}
  const value: unknown = JSON.parse(text)
  // The old name of the description of `settings.json`.
  if (name === 'settings.json' && isObject(value) && Object.hasOwn(value, OLD_NOTE)) {
    const { [OLD_NOTE]: old, ...rest } = value
    return Object.hasOwn(rest, 'description') ? rest : { ...rest, description: old }
  }
  return value
}

/** The value of a file whose top is an object. `undefined`: it is broken. */
export function loadObject(name: string, text: string): JsonObject | undefined {
  try {
    const value = load(name, text)
    return isObject(value) ? value : undefined
  }
  catch {
    return undefined
  }
}

/** The merge of lines (`git merge-file`). `undefined`: it did not merge cleanly. */
export type TextMerge = (base: string, mine: string, theirs: string) => Promise<string | undefined>

export interface Merged {
  text: string
  conflicts: Conflict[]
}

/**
 * The three texts of one file, merged. The result of the line merge is taken when it is clean and reads as the
 * merge by keys does, so the layout that was made by hand stays. A conflict with the path `[]` is one of the
 * whole file: a side is not JSON and the lines do not merge either.
 */
export async function mergeText(name: string, base: string, mine: string, theirs: string, textual: TextMerge): Promise<Merged> {
  let values: unknown[]
  try {
    values = [base, mine, theirs].map(text => load(name, text))
  }
  catch {
    const text = await textual(base, mine, theirs)
    return text === undefined ? { text: theirs, conflicts: [{ path: [] }] } : { text, conflicts: [] }
  }
  const conflicts: Conflict[] = []
  const merged = mergeValue(values[0], values[1], values[2], [], conflicts)
  let text = conflicts.length === 0 ? await textual(base, mine, theirs) : undefined
  if (text !== undefined) {
    try {
      if (!same(JSON.parse(text), merged))
        text = undefined
    }
    catch {
      text = undefined
    }
  }
  return { text: text ?? render(name, merged), conflicts }
}

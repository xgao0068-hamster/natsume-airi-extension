/**
 * Moves the two hooks of a Mac from `hammerspoon/plugins/natsume-desktop/` to `extension/hooks/`: the line
 * of zsh in `~/.zshrc` or `~/.zshrc.local`, and the three commands in `~/.claude/settings.json`.
 *
 * It changes only those paths. It backs up a file before it writes it, and a second run changes nothing.
 * A line or a command about a hook that it does not know stops it, and then no file is written.
 */
import { Buffer } from 'node:buffer'
import { constants } from 'node:fs'
import { access, chmod, copyFile, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

import { errorCode } from '../../extension/main/ports'

/** An old hook is any path that ends so: each earlier checkout had the hooks in this folder. */
const OLD_FOLDER = '/hammerspoon/plugins/natsume-desktop/'
const NEW_FOLDER = ['extension', 'hooks'] as const
const ZSH_HOOK = 'zsh-hook.zsh'
const CLAUDE_HOOK = 'claude-hook.sh'
/** The events of Claude Code and the word each one gives the hook, as `install_hooks.py` writes them. */
const CLAUDE_EVENTS: Readonly<Record<string, string>> = { UserPromptSubmit: 'start', Notification: 'wait', Stop: 'done' }
/** What a path may not hold, so that it stays one word of the shell. */
const SHELL_SPECIAL = /["'`$;&|()<>*?\\\n\r]/

export type Plan =
  | { kind: 'unchanged' }
  | { kind: 'change', text: string, count: number }
  | { kind: 'unknown', reasons: string[] }

export interface Places {
  /** The home folder. */
  home: string
  /** The folder of the new hooks, as an absolute path. */
  folder: string
}

/** The new path of a hook as it is written into a file: from `$HOME` where it is below the home folder. */
export function written(places: Places, name: string): string {
  const path = join(places.folder, name)
  return path.startsWith(`${places.home}/`) ? `$HOME${path.slice(places.home.length)}` : path
}

/** `old`: a hook at an old place. `new`: the hook at the new place. `undefined`: not a path that is known. */
function classify(path: string, name: string, places: Places): 'old' | 'new' | undefined {
  const rest = path.replace(/^(?:\$HOME|\$\{HOME\}|~)(?=\/)/, '')
  if (!path.startsWith('/') && rest === path)
    return undefined
  if (SHELL_SPECIAL.test(rest))
    return undefined
  const full = rest === path ? path : `${places.home}${rest}`
  if (full === join(places.folder, name))
    return 'new'
  return full.endsWith(`${OLD_FOLDER}${name}`) ? 'old' : undefined
}

/** A word of zsh: in double quotes, or without a space. */
const WORD = '("[^"]*"|[^\\s"\']+)'
const END = '([ \\t]*(?:[ \\t]#.*)?\\r?)'
/** The three ways in which a line can load the hook. Group 1 and the last group are kept as they are. */
const ZSH_SHAPES: readonly RegExp[] = [
  new RegExp(`^([ \\t]*ZM_NATSUME_HOOK=)${WORD}${END}$`),
  new RegExp(`^([ \\t]*(?:source|\\.)[ \\t]+)${WORD}${END}$`),
  new RegExp(`^([ \\t]*\\[\\[ -r )${WORD}( \\]\\] && (?:source|\\.) )${WORD}${END}$`),
]

const bare = (word: string): string => word.startsWith('"') ? word.slice(1, -1) : word

export function planZshrc(text: string, places: Places): Plan {
  const target = written(places, ZSH_HOOK)
  const reasons: string[] = []
  let count = 0
  const lines = text.split('\n').map((line, index) => {
    if (line.trimStart().startsWith('#') || !/zsh-hook\.zsh|ZM_NATSUME_HOOK=/.test(line))
      return line
    for (const [shape, pattern] of ZSH_SHAPES.entries()) {
      const match = pattern.exec(line)
      if (!match)
        continue
      const parts = match.slice(1) as string[]
      // Where the paths stand among the groups.
      const at = shape === 2 ? [1, 3] : [1]
      const words = at.map(i => parts[i]!)
      const kinds = words.map(word => classify(bare(word), ZSH_HOOK, places))
      if (kinds.includes(undefined) || new Set(words.map(bare)).size !== 1)
        break
      if (kinds[0] === 'new')
        return line
      for (const i of at)
        parts[i] = parts[i]!.startsWith('"') ? `"${target}"` : target
      count++
      return parts.join('')
    }
    reasons.push(`第 ${index + 1} 行提到夏目的 zsh 钩子，但不是认得的写法`)
    return line
  })
  if (reasons.length > 0)
    return { kind: 'unknown', reasons }
  return count === 0 ? { kind: 'unchanged' } : { kind: 'change', text: lines.join('\n'), count }
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }

/** Every string of a JSON value with the keys that lead to it. */
function strings(value: Json, path: readonly (string | number)[] = []): Array<{ path: readonly (string | number)[], value: string }> {
  if (typeof value === 'string')
    return [{ path, value }]
  if (value === null || typeof value !== 'object')
    return []
  return Object.entries(value).flatMap(([key, item]) => [
    ...(key.includes(CLAUDE_HOOK) ? [{ path: [...path, '(key)'], value: key }] : []),
    ...strings(item, [...path, Array.isArray(value) ? Number(key) : key]),
  ])
}

export function planClaudeSettings(text: string, places: Places): Plan {
  if (text.trim() === '')
    return { kind: 'unchanged' }
  let settings: Json
  try {
    settings = JSON.parse(text) as Json
  }
  catch {
    return { kind: 'unknown', reasons: ['不是合法的 JSON'] }
  }
  const target = written(places, CLAUDE_HOOK)
  const replaced = new Map<string, string>()
  const reasons: string[] = []
  const seen = new Set<string>()
  let count = 0
  for (const { path, value } of strings(settings)) {
    if (!value.includes(CLAUDE_HOOK))
      continue
    const [hooks, event, , list, , key] = path
    const word = typeof event === 'string' && Object.hasOwn(CLAUDE_EVENTS, event) ? CLAUDE_EVENTS[event] : undefined
    const command = /^sh "([^"]*)" (\w+)$/.exec(value)
    const kind = command && command[2] === word ? classify(command[1]!, CLAUDE_HOOK, places) : undefined
    if (path.length !== 6 || hooks !== 'hooks' || list !== 'hooks' || key !== 'command' || !kind) {
      reasons.push(`${path.join('.')} 提到夏目的 Claude 钩子，但不是认得的写法`)
      continue
    }
    // Two of them on one event would both run. Which one to remove is for the owner to say.
    if (seen.has(event as string))
      reasons.push(`${event as string} 上有两条夏目的钩子，先删掉一条`)
    seen.add(event as string)
    if (kind === 'old') {
      replaced.set(value, `sh "${target}" ${word!}`)
      count++
    }
  }
  if (reasons.length > 0)
    return { kind: 'unknown', reasons }
  if (count === 0)
    return { kind: 'unchanged' }
  // Only the strings of the old commands change, so every other byte of the file stays.
  const next = text.replace(/"(?:[^"\\]|\\.)*"/g, (literal) => {
    const command = replaced.get(JSON.parse(literal) as string)
    return command === undefined ? literal : JSON.stringify(command)
  })
  const expected = JSON.parse(JSON.stringify(settings), (_key, value: unknown) => typeof value === 'string' ? replaced.get(value) ?? value : value) as Json
  if (!isDeepStrictEqual(JSON.parse(next), expected))
    return { kind: 'unknown', reasons: ['替换后的内容和预期不一样'] }
  return { kind: 'change', text: next, count }
}

export interface MigrateOptions {
  home: string
  /** The checkout whose hooks the Mac is to use. */
  repo: string
  dryRun?: boolean
  now: () => Date
  say: (text: string) => void
}

interface Target {
  /** The path as the shell and Claude Code use it. It may be a link. */
  path: string
  /** Where the content is. It is written here, so a link stays a link. */
  real: string
  text: string
  plan: Plan
}

const two = (value: number): string => String(value).padStart(2, '0')
const stamp = (date: Date): string => `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`

async function readTarget(path: string, places: Places, plan: (text: string, places: Places) => Plan): Promise<Target | undefined> {
  let real: string
  let bytes: Buffer
  try {
    real = await realpath(path)
    bytes = await readFile(real)
  }
  catch (error) {
    if (errorCode(error) === 'ENOENT')
      return undefined
    return { path, real: path, text: '', plan: { kind: 'unknown', reasons: [`读不了（${errorCode(error) ?? '未知错误'}）`] } }
  }
  const text = bytes.toString('utf8')
  // A file that is not UTF-8 would not be written back as it was.
  if (!Buffer.from(text, 'utf8').equals(bytes))
    return { path, real, text, plan: { kind: 'unknown', reasons: ['不是 UTF-8 文本'] } }
  return { path, real, text, plan: plan(text, places) }
}

/** Returns `false` when nothing may be written, and then nothing was. */
export async function migrateHooks(options: MigrateOptions): Promise<boolean> {
  const { home, say } = options
  let folder: string
  try {
    folder = join(await realpath(options.repo), ...NEW_FOLDER)
    await access(join(folder, ZSH_HOOK))
    await access(join(folder, CLAUDE_HOOK))
    // A prepared release is an export without `.git`, and it is removed later.
    await access(join(folder, '..', '..', '.git'))
  }
  catch {
    say(`${options.repo} 不是带着新钩子的 git 检出。什么都没改。`)
    return false
  }
  const places = { home, folder }
  const below = folder.replace(home, '')
  if (SHELL_SPECIAL.test(below) || /\s/.test(below)) {
    say('检出目录的路径里有空格或特殊字符，写不进 shell 配置。什么都没改。')
    return false
  }

  const targets = (await Promise.all([
    readTarget(join(home, '.zshrc'), places, planZshrc),
    readTarget(join(home, '.zshrc.local'), places, planZshrc),
    readTarget(join(home, '.claude', 'settings.json'), places, planClaudeSettings),
  ])).filter(target => target !== undefined)

  const unknown = targets.filter(target => target.plan.kind === 'unknown')
  if (unknown.length > 0) {
    say('有认不出的内容，所有文件都没改：')
    for (const { path, plan } of unknown) {
      for (const reason of (plan as Extract<Plan, { kind: 'unknown' }>).reasons)
        say(`  - ${path}：${reason}`)
    }
    return false
  }
  const changes = targets.filter(target => target.plan.kind === 'change')
  if (changes.length === 0) {
    say('没有要换的旧路径，什么都没改。')
    return true
  }
  for (const { path, real, plan } of changes) {
    const { text, count } = plan as Extract<Plan, { kind: 'change' }>
    const where = path === real ? path : `${path}（链接到 ${real}）`
    if (options.dryRun) {
      say(`会换 ${where} 里的 ${count} 处`)
      continue
    }
    const backup = `${path}.bak-${stamp(options.now())}`
    await copyFile(real, backup, constants.COPYFILE_EXCL)
    const { mode } = await stat(real)
    const temporary = `${real}.natsume-tmp`
    await writeFile(temporary, text, { mode })
    await chmod(temporary, mode)
    await rename(temporary, real)
    say(`已换 ${where} 里的 ${count} 处，备份在 ${backup}`)
  }
  return true
}

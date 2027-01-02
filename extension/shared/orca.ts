/**
 * What is read from the to-do items of Orca bots with `orca bot item list` and `orca bot item show`: the words
 * of the setting, the arguments, the finding of the program, and the answers. It only reads. The watcher of the
 * extension and the Raycast extension both use it, so it imports nothing.
 *
 * Every argument goes to the program as one entry of a list. No command line is ever built from a name.
 */

export interface BotTarget {
  bot: string
  /** A paired Orca server. Without it, the Orca of this Mac. */
  server?: string
}

export const MAX_TARGETS = 8
export const MAX_NAME_CHARS = 100

/** A name that is safe to hand to the program: a leading dash would be read as a flag. */
function usable(name: string): boolean {
  // eslint-disable-next-line no-control-regex
  return name !== '' && name.length <= MAX_NAME_CHARS && !name.startsWith('-') && !/[\u0000-\u001F\u007F]/.test(name)
}

/** The setting: `bot@server`, or `bot` for this Mac, with commas or new lines between them. */
export function parseTargets(text: string): BotTarget[] {
  const out: BotTarget[] = []
  const seen = new Set<string>()
  // The commas and semicolons of both widths, and the ideographic comma.
  for (const part of text.split(/[,;\n\u3001\uFF0C\uFF1B]/)) {
    const entry = part.trim()
    if (entry === '')
      continue
    const at = entry.indexOf('@')
    const bot = (at < 0 ? entry : entry.slice(0, at)).trim()
    const server = at < 0 ? '' : entry.slice(at + 1).trim()
    if (!usable(bot) || (server !== '' && !usable(server)))
      continue
    const target = server === '' ? { bot } : { bot, server }
    const key = targetKey(target)
    if (!seen.has(key) && out.length < MAX_TARGETS) {
      seen.add(key)
      out.push(target)
    }
  }
  return out
}

export const targetKey = (target: BotTarget): string => target.server === undefined ? target.bot : `${target.bot}@${target.server}`

export const ITEM_STATUSES = ['needs_you', 'in_progress', 'waiting', 'planned', 'done', 'canceled'] as const
export type ItemStatus = typeof ITEM_STATUSES[number]

export const PAGE_LIMIT = 100

const on = (target: BotTarget): string[] => target.server === undefined ? [] : ['--environment', target.server]

/** `statuses`: only these. Without it, every item. The newest change comes first. */
export function listArgs(target: BotTarget, options: { statuses?: readonly ItemStatus[], cursor?: string, limit?: number } = {}): string[] {
  return [
    'bot', 'item', 'list',
    ...on(target),
    '--bot', target.bot,
    ...(options.statuses ? ['--status', options.statuses.join(',')] : ['--all']),
    '--limit', String(options.limit ?? PAGE_LIMIT),
    ...(options.cursor === undefined ? [] : ['--cursor', options.cursor]),
    '--json',
  ]
}

export function showArgs(target: BotTarget, uid: string): string[] {
  return ['bot', 'item', 'show', uid, ...on(target), '--json']
}

/** Where `orca` may be on a Mac, then the name for the search path: an application has a short one. */
export function orcaFiles(home: string): string[] {
  return [
    '/usr/local/bin/orca',
    '/opt/homebrew/bin/orca',
    `${home}/.orca/cli/bin/orca`,
    `${home}/.local/bin/orca`,
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    'orca',
  ]
}

export const ORCA_TIMEOUT_MS = 15_000
export const ORCA_MAX_BYTES = 8_000_000

export interface OrcaRun {
  /** `null`: it did not start, or was ended by a signal. */
  code: number | null
  stdout: string
  timedOut: boolean
}

export type OrcaExec = (file: string, args: string[], options: { timeoutMs: number, maxBytes: number }) => Promise<OrcaRun>

/** Why nothing could be read. */
export type OrcaFailure = 'no-command' | 'not-paired' | 'no-bot' | 'unreachable' | 'timeout' | 'bad-reply'

export type OrcaReply = { ok: true, result: unknown } | { ok: false, why: OrcaFailure }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The class of an error answer. Its message holds names, so only the class leaves here. */
function classify(error: unknown): OrcaFailure {
  if (!isObject(error))
    return 'bad-reply'
  const code = typeof error.code === 'string' ? error.code : ''
  if (code === 'invalid_argument') {
    const data = error.data
    if (data === undefined)
      return typeof error.message === 'string' && error.message.startsWith('No bot named') ? 'no-bot' : 'bad-reply'
    return isObject(data) && 'knownEnvironments' in data ? 'not-paired' : 'bad-reply'
  }
  if (/unauthori[sz]ed|forbidden|pairing/.test(code))
    return 'not-paired'
  if (/timeout/.test(code))
    return 'timeout'
  return /unavailable|unreachable|disconnected|closed|offline/.test(code) ? 'unreachable' : 'bad-reply'
}

export function readReply(run: OrcaRun): OrcaReply {
  if (run.timedOut)
    return { ok: false, why: 'timeout' }
  let value: unknown
  try {
    value = JSON.parse(run.stdout)
  }
  catch {
    return { ok: false, why: 'bad-reply' }
  }
  if (!isObject(value))
    return { ok: false, why: 'bad-reply' }
  // The program ends with 1 for an error, and says which on its output.
  if (value.ok === false)
    return { ok: false, why: classify(value.error) }
  return value.ok === true && run.code === 0 ? { ok: true, result: value.result } : { ok: false, why: 'bad-reply' }
}

/** Runs the first program of `files` that is there. */
export async function callOrca(exec: OrcaExec, files: readonly string[], args: string[]): Promise<OrcaReply> {
  for (const file of files) {
    const run = await exec(file, args, { timeoutMs: ORCA_TIMEOUT_MS, maxBytes: ORCA_MAX_BYTES }).catch(() => undefined)
    if (run && (run.code !== null || run.timedOut || run.stdout !== ''))
      return readReply(run)
  }
  return { ok: false, why: 'no-command' }
}

export interface ItemQuestion {
  question: string
  options: Array<{ label: string, recommended: boolean }>
}

export interface BotItem {
  uid: string
  number?: number
  title: string
  status: ItemStatus | 'other'
  /** The time of the newest change, in the clock of the server, in milliseconds. */
  changedAt: number
  closedAt?: number
  /** What it waits on. */
  waitText?: string
  /** The words around the questions. */
  context?: string
  questions: ItemQuestion[]
  closeNote?: string
  description?: string
}

const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() !== '' ? value : undefined
const time = (value: unknown): number | undefined => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []

function readQuestion(value: unknown): ItemQuestion | undefined {
  if (!isObject(value))
    return undefined
  const question = text(value.question)
  if (question === undefined)
    return undefined
  const options = list(value.replies).flatMap((reply) => {
    const label = isObject(reply) ? text(reply.label) : undefined
    return label === undefined ? [] : [{ label, recommended: (reply as Record<string, unknown>).recommended === true }]
  })
  return { question, options }
}

/** One item, or `undefined` for one without an id or a status. */
export function readItem(value: unknown): BotItem | undefined {
  if (!isObject(value))
    return undefined
  const uid = text(value.uid)
  if (uid === undefined || uid.length > 200 || !usable(uid.slice(0, MAX_NAME_CHARS)) || typeof value.status !== 'string')
    return undefined
  const status = ITEM_STATUSES.find(known => known === value.status) ?? 'other'
  const question = isObject(value.question) ? value.question : {}
  const number = time(value.number)
  const closedAt = time(value.closedAt)
  const waitText = isObject(value.wait) ? text(value.wait.text) : undefined
  const context = text(question.gist) ?? text(question.text)
  const closeNote = text(value.closeNote)
  const description = text(value.description)
  return {
    uid,
    title: text(value.title) ?? '',
    status,
    changedAt: time(value.updatedAt) ?? time(value.lastActivityAt) ?? 0,
    questions: list(question.decisions).flatMap(entry => readQuestion(entry) ?? []),
    ...(number === undefined ? {} : { number }),
    ...(closedAt === undefined ? {} : { closedAt }),
    ...(waitText === undefined ? {} : { waitText }),
    ...(context === undefined ? {} : { context }),
    ...(closeNote === undefined ? {} : { closeNote }),
    ...(description === undefined ? {} : { description }),
  }
}

export interface ItemPage {
  items: BotItem[]
  /** The cursor of the next page, when there is one. */
  next?: string
}

/** One page of `item list`. `undefined`: it cannot be read. */
export function readPage(result: unknown): ItemPage | undefined {
  if (!isObject(result) || !Array.isArray(result.items))
    return undefined
  const items = result.items.flatMap(entry => readItem(entry) ?? [])
  if (items.length === 0 && result.items.length > 0)
    return undefined
  const next = text(result.nextCursor)
  return { items, ...(next === undefined ? {} : { next }) }
}

/** The words of the newest event of `item show` that has any: a comment, or the words around a question. */
export function latestNote(result: unknown): string | undefined {
  if (!isObject(result))
    return undefined
  let found: { at: number, note: string } | undefined
  for (const event of list(result.events)) {
    if (!isObject(event) || !isObject(event.data))
      continue
    const ask = isObject(event.data.ask) ? event.data.ask : {}
    const note = text(event.data.text) ?? text(ask.context)
    const at = time(event.at) ?? 0
    if (note !== undefined && (!found || at >= found.at))
      found = { at, note }
  }
  return found?.note
}

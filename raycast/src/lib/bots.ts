/**
 * The work in the background, for Raycast: which Orca bots to read (the setting that the extension keeps on
 * this Mac), one read of all of them, and the order of what is shown. It only reads. `orca` gets a list of
 * arguments and no shell.
 */
import type { BotItem, BotTarget, ItemStatus, OrcaExec, OrcaFailure } from '../../../extension/shared/orca'

import { callOrca, latestNote, listArgs, orcaFiles, parseTargets, readPage, showArgs, targetKey } from '../../../extension/shared/orca'

/** The file of the watch process of the extension, under `Application Support`. */
export const KEPT_FILE = 'desk.json'
/** The most pages of one list. */
export const BOARD_PAGES = 10
/** A day turns at this hour, as for the other numbers of the day of the extension. */
export const DAY_TURNS_AT = 4

/** The bots of the setting, from the text of the kept file. Without the file or the setting, none. */
export function keptTargets(kept: string | undefined): BotTarget[] {
  try {
    const value = JSON.parse(kept ?? '') as { config?: { orcaBots?: unknown } }
    const text = value.config?.orcaBots
    return typeof text === 'string' ? parseTargets(text) : []
  }
  catch {
    return []
  }
}

export interface BoardItem extends BotItem {
  bot: BotTarget
}

export interface BoardFailure {
  bot: BotTarget
  why: OrcaFailure
}

export interface Board {
  targets: BotTarget[]
  needs: BoardItem[]
  inProgress: BoardItem[]
  waiting: BoardItem[]
  doneToday: BoardItem[]
  failures: BoardFailure[]
  /** A list was longer than was read. */
  cut: boolean
}

export interface OrcaPorts {
  launch: OrcaExec
  home: string
}

const call = (ports: OrcaPorts, args: string[]) => callOrca(ports.launch, orcaFiles(ports.home), args)

type Read = { items: BotItem[], cut: boolean } | { why: OrcaFailure }

async function readList(ports: OrcaPorts, target: BotTarget, statuses: readonly ItemStatus[], since?: number): Promise<Read> {
  const items: BotItem[] = []
  let cursor: string | undefined
  for (let count = 0; count < BOARD_PAGES; count += 1) {
    const reply = await call(ports, listArgs(target, { statuses, ...(cursor === undefined ? {} : { cursor }) }))
    if (!reply.ok)
      return { why: reply.why }
    const page = readPage(reply.result)
    if (!page)
      return { why: 'bad-reply' }
    items.push(...page.items)
    // The newest change comes first: what is older than `since` is not wanted.
    if (page.next === undefined || (since !== undefined && (page.items.at(-1)?.changedAt ?? 0) < since))
      return { items, cut: false }
    cursor = page.next
  }
  return { items, cut: true }
}

export function startOfDay(now: number): number {
  const day = new Date(now)
  if (day.getHours() < DAY_TURNS_AT)
    day.setDate(day.getDate() - 1)
  day.setHours(DAY_TURNS_AT, 0, 0, 0)
  return day.getTime()
}

/**
 * Reads all bots at once. A bot that cannot be read is named with its reason, and the others are shown.
 * `withDone`: also what was done today.
 */
export async function readBoard(ports: OrcaPorts, targets: BotTarget[], options: { now: number, withDone: boolean }): Promise<Board> {
  const today = startOfDay(options.now)
  const board: Board = { targets, needs: [], inProgress: [], waiting: [], doneToday: [], failures: [], cut: false }
  const reads = await Promise.all(targets.map(async (bot) => {
    const [open, done] = await Promise.all([
      readList(ports, bot, ['needs_you', 'in_progress', 'waiting']),
      options.withDone ? readList(ports, bot, ['done'], today) : Promise.resolve<Read>({ items: [], cut: false }),
    ])
    return { bot, open, done }
  }))
  for (const { bot, open, done } of reads) {
    if ('why' in open || 'why' in done) {
      board.failures.push({ bot, why: 'why' in open ? open.why : (done as { why: OrcaFailure }).why })
      continue
    }
    board.cut ||= open.cut || done.cut
    for (const item of open.items) {
      const into = item.status === 'needs_you' ? board.needs : item.status === 'in_progress' ? board.inProgress : item.status === 'waiting' ? board.waiting : undefined
      into?.push({ ...item, bot })
    }
    for (const item of done.items) {
      if (item.status === 'done' && (item.closedAt ?? 0) >= today)
        board.doneToday.push({ ...item, bot })
    }
  }
  for (const section of [board.needs, board.inProgress, board.waiting, board.doneToday])
    section.sort((a, b) => b.changedAt - a.changedAt)
  return board
}

/** The newest note of one item, when it can be read. */
export async function readNote(ports: OrcaPorts, item: BoardItem): Promise<{ note?: string, why?: OrcaFailure }> {
  const reply = await call(ports, showArgs(item.bot, item.uid))
  if (!reply.ok)
    return { why: reply.why }
  const note = latestNote(reply.result)
  return note === undefined ? {} : { note }
}

export const itemKey = (item: BoardItem): string => `${targetKey(item.bot)}\n${item.uid}`

/** Text of another program inside a line of markdown: it must not become a heading, a link, or a picture. */
export const plain = (text: string): string => text.replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>#!|]/g, '\\$&')

/** The markdown of "I am leaving" and of one item. Pure: the words are in `texts.ts`. */
import type { Board, BoardFailure, BoardItem } from './bots'

import { targetKey } from '../../../extension/shared/orca'
import { plain } from './bots'
import { BOARD_ERROR_TEXTS, BOARD_TEXTS } from './texts'

const title = (item: BoardItem): string => item.title === '' ? `#${item.number ?? '?'}` : plain(item.title)

export const failureLine = (failure: BoardFailure): string => `- ${plain(targetKey(failure.bot))}：${BOARD_ERROR_TEXTS[failure.why]}`

function questionLines(item: BoardItem): string[] {
  const out = item.context === undefined ? [] : [item.context, '']
  for (const question of item.questions) {
    out.push(`**${plain(question.question)}**`, '')
    for (const option of question.options)
      out.push(`- ${plain(option.label)}${option.recommended ? BOARD_TEXTS.recommended : ''}`)
    out.push('')
  }
  return out
}

/** All that waits for you on one page, and what goes on without you. It never says "go" over a list that it could not read. */
export function leavingText(board: Board): string {
  if (board.targets.length === 0)
    return [`# ${BOARD_TEXTS.noTargets}`, '', BOARD_TEXTS.noTargetsHint].join('\n')
  const complete = board.failures.length === 0 && !board.cut
  const many = board.targets.length > 1
  const from = (item: BoardItem): string => many ? `（${plain(targetKey(item.bot))}）` : ''
  const count = board.needs.length
  const head = count > 0
    ? (complete ? BOARD_TEXTS.needs(count) : BOARD_TEXTS.needsUnknown(count))
    : (complete ? BOARD_TEXTS.goAhead : BOARD_TEXTS.notSure)
  const out = [`# ${head}`, '']
  if (board.failures.length > 0)
    out.push(`## ${BOARD_TEXTS.failed}`, '', ...board.failures.map(failureLine), '')
  if (board.cut)
    out.push(BOARD_TEXTS.cut, '')
  board.needs.forEach((item, index) => {
    out.push(`## ${index + 1}. ${title(item)}${from(item)}`, '', ...questionLines(item))
  })
  out.push(`## ${BOARD_TEXTS.meanwhile}`, '')
  const going = [
    ...board.inProgress.map(item => `- ${title(item)}${from(item)}：${BOARD_TEXTS.inProgress}`),
    ...board.waiting.map(item => `- ${title(item)}${from(item)}：${item.waitText === undefined ? BOARD_TEXTS.waiting : BOARD_TEXTS.waitingOn(plain(item.waitText))}`),
  ]
  out.push(...(going.length > 0 ? going : [BOARD_TEXTS.nothingMeanwhile]))
  return out.join('\n')
}

/** One item with its newest note. */
export function itemText(item: BoardItem, read: { note?: string, why?: BoardFailure['why'] } | undefined): string {
  const out = [`# ${title(item)}`, '']
  if (item.questions.length > 0)
    out.push(...questionLines(item))
  out.push(`## ${BOARD_TEXTS.latest}`, '')
  if (read === undefined)
    return [...out, BOARD_TEXTS.loading].join('\n')
  if (read.why !== undefined)
    out.push(BOARD_TEXTS.noteFailed(BOARD_ERROR_TEXTS[read.why]), '')
  // The list has these too, for an item without a comment or when it cannot be read.
  out.push(read.note ?? item.waitText ?? item.closeNote ?? item.description ?? BOARD_TEXTS.noNote)
  return out.join('\n')
}

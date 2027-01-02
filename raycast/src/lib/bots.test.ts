import type { OrcaExec } from '../../../extension/shared/orca'
import type { Board } from './bots'

import { describe, expect, it } from 'vitest'

import { fakeOrca } from '../../../extension/shared/orca-test-support'
import { itemText, leavingText } from './board-text'
import { keptTargets, readBoard, readNote, startOfDay } from './bots'
import { BOARD_ERROR_TEXTS, BOARD_TEXTS } from './texts'

const NOON = new Date(2026, 10, 2, 12).getTime()

/** The made-up `orca` behind the runner that Raycast uses. */
function ports(orca: ReturnType<typeof fakeOrca>): { launch: OrcaExec, home: string } {
  return {
    home: '/home/user',
    launch: async (_file, args) => {
      const reply = await orca.run(args)
      // The kinds of failure as the program says them.
      const errors = { 'unreachable': { code: 'remote_runtime_unavailable' }, 'no-bot': { code: 'invalid_argument', message: 'No bot named x' } } as const
      return {
        code: reply.ok ? 0 : 1,
        timedOut: false,
        stdout: JSON.stringify(reply.ok ? { ok: true, result: reply.result } : { ok: false, error: errors[reply.why as keyof typeof errors] }),
      }
    },
  }
}

const read = (orca: ReturnType<typeof fakeOrca>, setting: string, withDone = true): Promise<Board> =>
  readBoard(ports(orca), keptTargets(JSON.stringify({ config: { orcaBots: setting } })), { now: NOON, withDone })

describe('the bots of the kept file', () => {
  it('reads the setting, and has none without it', () => {
    expect(keptTargets('{"config":{"orcaBots":"a@s"}}')).toEqual([{ bot: 'a', server: 's' }])
    for (const text of [undefined, '', 'nonsense', '{}', '{"config":{}}', '{"config":{"orcaBots":5}}'])
      expect(keptTargets(text)).toEqual([])
  })
})

describe('the board', () => {
  it('sorts by what needs you, goes on, waits, and was done today', async () => {
    const orca = fakeOrca()
    orca.put('a', 'ask', 'needs_you')
    orca.put('a', 'go', 'in_progress')
    orca.put('a', 'wait', 'waiting', { wait: { text: 'a reply' } })
    orca.put('a', 'today', 'done', { closedAt: NOON - 3600_000 })
    orca.put('a', 'yesterday', 'done', { closedAt: NOON - 86_400_000 })
    orca.put('a', 'dropped', 'canceled', { closedAt: NOON })
    orca.put('a', 'later', 'planned')
    const board = await read(orca, 'a')
    expect([board.needs, board.inProgress, board.waiting, board.doneToday].map(list => list.map(item => item.uid)))
      .toEqual([['ask'], ['go'], ['wait'], ['today']])
    expect(board.failures).toEqual([])
  })

  it('turns the day at four in the morning', () => {
    expect(startOfDay(new Date(2026, 10, 2, 1).getTime())).toBe(new Date(2026, 10, 1, 4).getTime())
    expect(startOfDay(NOON)).toBe(new Date(2026, 10, 2, 4).getTime())
  })

  it('reads every page', async () => {
    const orca = fakeOrca()
    for (let i = 0; i < 250; i += 1)
      orca.put('a', `ask-${i}`, 'needs_you')
    const board = await read(orca, 'a')
    expect(board.needs).toHaveLength(250)
    expect(board.cut).toBe(false)
  })

  it('names the bot that cannot be read, and shows the others', async () => {
    const orca = fakeOrca()
    orca.put('a', 'ask', 'needs_you')
    orca.failing.set('b@s', 'unreachable')
    const board = await read(orca, 'a, b@s, c')
    expect(board.needs.map(item => item.uid)).toEqual(['ask'])
    expect(board.failures.map(failure => [failure.bot.bot, failure.why])).toEqual([['b', 'unreachable'], ['c', 'no-bot']])
  })
})

describe('heading out', () => {
  it('lists all that waits with its questions and options, and what goes on', async () => {
    const orca = fakeOrca()
    orca.put('a', 'ask', 'needs_you', { title: 'the colour', question: { gist: 'Two are left.', decisions: [{ question: 'Which one?', replies: [{ label: 'red', recommended: true }, { label: 'blue' }] }] } })
    orca.put('a', 'go', 'in_progress', { title: 'the wall' })
    orca.put('a', 'wait', 'waiting', { title: 'the door', wait: { text: 'paint to dry' } })
    const text = leavingText(await read(orca, 'a', false))
    for (const part of [BOARD_TEXTS.needs(1), 'the colour', 'Two are left.', 'Which one?', `red（${BOARD_TEXTS.recommended}）`, '- blue', BOARD_TEXTS.meanwhile, 'the wall', 'the door', 'paint to dry'])
      expect(text).toContain(part)
    expect(orca.calls.some(args => args.includes('done'))).toBe(false)
  })

  it('says to go only when every bot was read and nothing waits', async () => {
    const orca = fakeOrca()
    orca.put('a', 'go', 'in_progress')
    expect(leavingText(await read(orca, 'a', false))).toContain(BOARD_TEXTS.goAhead)
    const partly = leavingText(await read(orca, 'a, missing', false))
    expect(partly).not.toContain(BOARD_TEXTS.goAhead)
    expect(partly).toContain(BOARD_ERROR_TEXTS['no-bot'])
  })

  it('says how to set it up without a bot', async () => {
    const text = leavingText(await read(fakeOrca(), '', false))
    expect(text).toContain(BOARD_TEXTS.noTargetsHint)
    expect(text).not.toContain(BOARD_TEXTS.goAhead)
  })

  it('keeps a title from being read as markdown', async () => {
    const orca = fakeOrca()
    orca.put('a', 'ask', 'needs_you', { title: '![x](y) # z\nnext' })
    const text = leavingText(await read(orca, 'a', false))
    expect(text).not.toContain('![x]')
    expect(text).toContain('\\!\\[x\\](y) \\# z next')
  })
})

describe('the details of an item', () => {
  it('shows the newest note, and the words of the list without one', async () => {
    const orca = fakeOrca()
    orca.put('a', 'wait', 'waiting', { wait: { text: 'paint to dry' } })
    const item = (await read(orca, 'a')).waiting[0]!
    expect(await readNote(ports(orca), item)).toEqual({})
    expect(itemText(item, {})).toContain('paint to dry')
    orca.events.set('wait', [{ at: 1, data: { text: 'still wet' } }])
    expect(itemText(item, await readNote(ports(orca), item))).toContain('still wet')
    expect(itemText(item, undefined)).toContain(BOARD_TEXTS.loading)
  })
})

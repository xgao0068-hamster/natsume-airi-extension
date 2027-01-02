/** The cases of the gate in `natsume-desktop_spec.lua` and `day_spec.lua`, ported one by one. */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import type { Queued } from './gate'

import { EXEMPT, Gate, KEEP, pickBacklog, queue } from './gate'

const ok = { ok: true }
const no = (why: string) => ({ ok: false, why })
const later = (why: string) => ({ ok: false, why, wait: true })
type Line = Queued & { text: string }

describe('the gate: when she does not speak', () => {
  it('lets a line through when nothing is going on', () => {
    expect(new Gate().check('greet', 0, {})).toEqual(ok)
  })

  it('drops the line in a meeting, in do-not-disturb, full screen, in a game, locked, away, hidden', () => {
    const gate = new Gate()
    for (const flag of ['meeting', 'focus', 'fullscreen', 'game', 'locked', 'away', 'hidden'])
      expect(gate.check('download', 0, { [flag]: true }), flag).toMatchObject({ ok: false })
  })

  it('gives "game" and not "full screen" for a game, so that the line is kept', () => {
    expect(new Gate().check('event', 0, { game: true, fullscreen: true })).toEqual(no('game'))
  })

  it('keeps the newest of a kind, and does not keep a greeting or the network', () => {
    const list: Line[] = []
    expect(queue(list, { kind: 'sit', text: 'a', at: 0 })).toBe(true)
    expect(queue(list, { kind: 'sit', text: 'b', at: 5 })).toBe(true)
    expect(queue(list, { kind: 'greet', text: '早', at: 5 })).toBe(false)
    expect(queue(list, { kind: 'net', text: '网断了。', at: 5 })).toBe(false)
    expect(list).toHaveLength(1)
    expect(list[0]).toMatchObject({ text: 'b', expire: 5 + KEEP.sit! })
  })

  it('catches up the calendar and 10% battery first, at most 2, without what is over', () => {
    const list: Line[] = []
    queue(list, { kind: 'shell', text: '命令', at: 10 })
    queue(list, { kind: 'sit', text: '久坐', at: 20 })
    queue(list, { kind: 'battery10', text: '10%', at: 30 })
    queue(list, { kind: 'event', text: '日程', at: 40, expire: 100 })
    queue(list, { kind: 'shot', text: '截图', at: 0 })
    expect(pickBacklog(list, 400, 2).map(item => item.text)).toEqual(['10%', '命令'])
    expect(pickBacklog(list, 50, 2).map(item => item.text)).toEqual(['10%', '日程'])
  })

  it('waits a moment while you use the launcher, a talk key, the chat card, or hold her', () => {
    expect(new Gate().check('download', 0, { busy: true })).toEqual(later('busy'))
  })

  it('still says the two lines of the meeting itself, but not in do-not-disturb', () => {
    const gate = new Gate()
    expect(gate.check('meeting', 0, { meeting: true })).toEqual(ok)
    expect(gate.check('meeting', 0, { meeting: true, focus: true })).toEqual(no('doNotDisturb'))
  })

  it('stops the 4th line of an hour, and speaks again an hour later', () => {
    const gate = new Gate(3)
    for (let i = 1; i <= 3; i++) {
      expect(gate.check('sit', i, {})).toEqual(ok)
      gate.spent('sit', i)
    }
    expect(gate.check('back', 10, {})).toEqual(no('cap'))
    expect(gate.check('back', 3602, {})).toEqual(ok)
  })

  it('does not count the calendar, 10% battery, or a meeting', () => {
    const gate = new Gate(1)
    gate.spent('sit', 0)
    expect(gate.check('event', 1, {})).toEqual(ok)
    expect(gate.check('battery10', 1, {})).toEqual(ok)
    gate.spent('event', 1)
    gate.spent('battery10', 1)
    gate.spent('meeting', 1)
    expect(gate.count(2)).toBe(1)
  })

  it('does not count the wait of Claude', () => {
    const gate = new Gate(1)
    gate.spent('sit', 0)
    expect(gate.check('claudeWait', 1, {})).toEqual(ok)
    expect(gate.check('claudeDone', 1, {})).toEqual(no('cap'))
  })

  it('keeps quiet while WeChat is in front, but not for the late bedtime line', () => {
    const gate = new Gate()
    expect(gate.check('download', 0, { wechat: true })).toEqual(no('wechat'))
    expect(gate.check('bedtime', 0, { wechat: true, wechatNight: true })).toEqual(ok)
    expect(queue([], { kind: 'wechatBacklog', at: 0 })).toBe(true)
  })

  it('keeps other lines while you study, and says the end of it outside the cap', () => {
    const gate = new Gate(1)
    expect(gate.check('sit', 0, { studying: true })).toEqual(no('studying'))
    expect(gate.check('studyDone', 0, { studying: true })).toEqual(ok)
    gate.spent('sit', 0)
    expect(gate.check('studyDone', 1, {})).toEqual(ok)
    const list: Queued[] = []
    for (const [i, kind] of ['sit', 'shell', 'download', 'event'].entries())
      queue(list, { kind, at: i + 1, ...(kind === 'event' ? { expire: 999 } : {}) })
    expect(pickBacklog(list, 10, 2)).toHaveLength(2)
  })

  it('in a quiet app says only the calendar, Claude, and the end of study; a "more" app raises the cap by 2', () => {
    const gate = new Gate(3)
    expect(gate.check('sit', 0, { appQuiet: true })).toEqual(no('apps'))
    // An item of your bots that waits for you (PRO-1638) is like Claude that waits. One that was done is not.
    for (const kind of ['event', 'claudeWait', 'studyDone', 'botAsk'])
      expect(gate.check(kind, 0, { appQuiet: true }), kind).toEqual(ok)
    expect(gate.check('botDone', 0, { appQuiet: true })).toEqual(no('apps'))
    for (let i = 1; i <= 3; i++)
      gate.spent('sit', i)
    expect(gate.check('back', 5, {})).toEqual(no('cap'))
    expect(gate.check('back', 5, { appMore: true })).toEqual(ok)
    expect(queue([], { kind: 'sit', at: 0 })).toBe(true)
  })

  it('waits while you type, except for the calendar, 10% battery, a meeting, the end of study', () => {
    const gate = new Gate()
    expect(gate.check('download', 0, { typing: true })).toEqual(later('typing'))
    expect(gate.check('claudeWait', 0, { typing: true })).toEqual(later('typing'))
    for (const kind of ['event', 'battery10', 'meeting', 'studyDone'])
      expect(gate.check(kind, 0, { typing: true }), kind).toEqual(ok)
    expect(gate.check('download', 0, { typing: false })).toEqual(ok)
  })

  it('goes by the strictest of several reasons: a meeting drops the line, WeChat keeps it', () => {
    const gate = new Gate()
    const all = { appQuiet: true, studying: true, typing: true, wechat: true, meeting: true }
    expect(gate.check('download', 0, all)).toEqual(no('meeting'))
    expect(gate.check('download', 0, { ...all, meeting: false })).toEqual(no('wechat'))
  })
})

describe('the tables of the gate', () => {
  it('are those of gate.lua', async () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const source = await readFile(join(root, 'extension', 'legacy-fixtures', 'plugins', 'natsume-desktop', 'gate.lua'), 'utf8')
    const table = (name: string) => new RegExp(`G\\.${name} = \\{([\\s\\S]*?)\\}`).exec(source)![1]!.replace(/--[^\n]*/g, '')
    const exempt = [...table('EXEMPT').matchAll(/(\w+) = true/g)].map(match => match[1])
    // `botAsk` is newer than the plugin (PRO-1638): an item that waits for you is like `claudeWait`.
    expect([...EXEMPT].sort()).toEqual([...exempt, 'botAsk'].sort())
    const keep = Object.fromEntries([...table('KEEP').matchAll(/(\w+) = (\d+)/g)].map(match => [match[1], Number(match[2])]))
    expect({ ...KEEP }).toEqual(keep)
  })
})

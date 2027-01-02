import { describe, expect, it } from 'vitest'

import { agendaRig, todo } from '../agenda-test-support'
import { fingerprint } from '../ledger'
import { at } from '../test-support'
import { FAIL_LINE } from './reminders'

const LINE = '到点了：交报告'
const h = fingerprint('r', 'A', at(10, 1))
const due = (extra: Record<string, unknown> = {}) => agendaRig({ agenda: { reminders: [todo(extra)] } })
/** The same with the watcher of WeChat, which keeps her lines while it is in front. */
const inChat = () => agendaRig({ items: ['reminders', 'calendar', 'wechat'], agenda: { reminders: [todo()] } })

describe('a reminder that falls due', () => {
  it('is said once, with done, later, and put away', async () => {
    const r = await due()
    expect(r.texts()).toEqual([])
    await r.step(60)
    expect(r.texts()).toEqual([LINE])
    expect(r.said()[0]).toMatchObject({ kind: 'todo', pose: 'agenda', voiced: true })
    expect(r.ids()).toBe('done,later,dismiss')
    expect(r.card()!.ttlMs).toBeGreaterThan(55_000)
    await r.step(600)
    expect(r.texts()).toEqual([LINE])
  })

  it('is not said for a whole day, or without a time', async () => {
    const r = await agendaRig({ agenda: { reminders: [todo({ allDay: true }), todo({ id: 'B', due: undefined })] } })
    await r.step(120)
    expect(r.texts()).toEqual([])
  })

  it('is said after a sleep over its time, one time', async () => {
    const r = await due()
    await r.sleep(3 * 3600)
    await r.step(10)
    expect(r.texts()).toEqual([LINE])
    // Half an hour after its time there is no card.
    expect(r.card()).toBeUndefined()
    await r.step(10)
    expect(r.texts()).toHaveLength(1)
  })

  it('is not said again after AIRI starts again', async () => {
    const first = await due()
    await first.step(60)
    const second = await agendaRig({ now: at(10, 5), ledger: structuredClone(first.stored.ledger), agenda: { reminders: [todo()] } })
    await second.step(30)
    expect(second.texts()).toEqual([])
  })

  it('is said after a start when it fell due in the last 30 minutes and nobody said it', async () => {
    const r = await agendaRig({ now: at(10, 20), ledger: { since: at(9), entries: [] }, agenda: { reminders: [todo()] } })
    await r.step(5)
    expect(r.texts()).toEqual([LINE])
  })

  it('is not said after a start when it is older than that, or older than the list', async () => {
    for (const options of [{ now: at(10, 40), ledger: { since: at(9), entries: [] } }, { now: at(10, 5) }]) {
      const r = await agendaRig({ ...options, agenda: { reminders: [todo()] } })
      await r.step(10)
      expect(r.texts()).toEqual([])
    }
  })

  it('is said after a start when it was held, however long ago', async () => {
    const r = await agendaRig({ now: at(13), ledger: { since: at(9), entries: [{ h, t: at(10, 1), again: at(10, 1) }] }, agenda: { reminders: [todo()] } })
    await r.step(10)
    expect(r.texts()).toEqual([LINE])
  })

  it('is not said when it was marked done before its time', async () => {
    const r = await due()
    r.agenda.reminders = []
    await r.step(120)
    expect(r.texts()).toEqual([])
  })

  it('says nothing while the helper is gone, and says it when the next one tells the list', async () => {
    const r = await due()
    r.agenda.gone()
    await r.step(120)
    expect(r.texts()).toEqual([])
    r.agenda.push()
    await r.step(5)
    expect(r.texts()).toEqual([LINE])
  })

  it('is said also when the lines of this hour are used up', async () => {
    const r = await agendaRig({ config: { perHour: 0 }, agenda: { reminders: [todo()] } })
    await r.step(60)
    expect(r.texts()).toEqual([LINE])
  })

  it('that you put off is dropped when the alert is switched off', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('later')
    r.handle({ v: 1, type: 'desk.config', config: { reminderAlert: false } })
    await r.step(5)
    r.handle({ v: 1, type: 'desk.config', config: { reminderAlert: true } })
    await r.step(15 * 60)
    expect(r.texts()).toEqual([LINE])
  })

  it('is not said when the alert is switched off, and nothing older comes when it is on again', async () => {
    const r = await agendaRig({ config: { reminderAlert: false }, agenda: { reminders: [todo()] } })
    await r.step(120)
    r.handle({ v: 1, type: 'desk.config', config: { reminderAlert: true } })
    await r.step(30)
    expect(r.texts()).toEqual([])
  })
})

describe('the buttons', () => {
  it('"done" marks it one time, with the time of the card', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('done')
    await r.pick('done')
    expect(r.writes()).toEqual([['complete', '--id', 'A', '--due', String(at(10, 1))]])
    r.agenda.reminders = []
    await r.step(600)
    expect(r.texts()).toEqual([LINE])
  })

  it('"done" that fails is answered with one fixed line', async () => {
    for (const error of ['save', 'notfound', 'changed', 'timeout']) {
      const r = await due()
      r.agenda.fails.complete = error
      await r.step(60)
      await r.pick('done')
      expect(r.texts(), error).toEqual([LINE, FAIL_LINE])
    }
  })

  it('answers a failed "done" at once while you type', async () => {
    const r = await due()
    r.agenda.fails.complete = 'save'
    await r.step(60)
    await r.step(2, 0)
    await r.pick('done')
    expect(r.texts().at(-1)).toBe(FAIL_LINE)
  })

  it('sends a notification for a failed "done" in a meeting or do-not-disturb', async () => {
    const r = await due()
    r.agenda.fails.complete = 'save'
    await r.step(60)
    r.main({ dnd: true })
    await r.pick('done')
    expect(r.texts()).toEqual([LINE])
    expect(r.of('desk.notify')).toMatchObject([{ title: '提醒事项', body: FAIL_LINE, reminders: true }])
  })

  it('"later" says it again after ten minutes, one time, and changes nothing in the app', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('later')
    await r.step(590)
    expect(r.texts()).toEqual([LINE])
    await r.step(20)
    expect(r.texts()).toEqual([LINE, LINE])
    expect(r.ids()).toBe('done,dismiss')
    await r.step(900)
    expect(r.texts()).toHaveLength(2)
    expect(r.writes()).toEqual([])
  })

  it('does not say a "later" one that was done in the app meanwhile', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('later')
    r.agenda.reminders = []
    await r.step(700)
    expect(r.texts()).toEqual([LINE])
  })

  it('does not transfer a snooze to a different overdue time', async () => {
    const r = await due()
    await r.step(60)
    const original = r.card()
    await r.pick('later')
    await r.step(590)
    const earlier = at(9, 45)
    r.agenda.reminders = [todo({ due: earlier })]
    await r.step(20)
    expect(r.texts()).toEqual([LINE])
    expect(r.card()).toBe(original)
    expect(r.of('desk.notify')).toEqual([])
    expect(r.stored.ledger?.entries.map(entry => entry.h)).toEqual([h])
    expect(r.stored.ledger?.entries[0]?.again).toBeUndefined()
  })

  it('retires a "later" one at the first list that has its time removed', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('later')
    r.agenda.reminders = [todo({ due: undefined })]
    await r.step(250)
    expect.soft(r.stored.ledger?.entries.find(entry => entry.h === h)?.again).toBeUndefined()
    r.agenda.reminders = [todo()]
    await r.step(370)
    expect(r.texts()).toEqual([LINE])
    expect(r.of('desk.notify')).toEqual([])
  })

  it('keeps a "later" one while the helper is gone', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('later')
    r.agenda.gone()
    await r.step(250)
    expect(r.stored.ledger?.entries.find(entry => entry.h === h)?.again).toBe(at(10, 11) + 5)
    r.agenda.push()
    await r.step(400)
    expect(r.texts()).toEqual([LINE, LINE])
  })

  it('allows a new first alert inside the sweep window of an older ledger', async () => {
    const r = await agendaRig({ ledger: { since: at(9), entries: [] }, agenda: { reminders: [todo()] } })
    await r.step(60)
    await r.pick('later')
    r.agenda.reminders = [todo({ due: at(9, 45), title: '交新稿' })]
    await r.step(250)
    expect(r.texts()).toEqual([LINE, '到点了：交新稿'])
    expect(r.ids()).toBe('done,later,dismiss')
    expect(r.stored.ledger?.entries.find(entry => entry.h === h)?.again).toBeUndefined()
    await r.step(370)
    expect(r.texts()).toHaveLength(2)
  })

  it('offers "later" again when the time of the reminder was changed', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('later')
    r.agenda.reminders = [todo({ due: at(10, 20) })]
    await r.step(20 * 60)
    expect(r.texts()).toEqual([LINE, LINE])
    expect(r.ids()).toBe('done,later,dismiss')
  })

  it('"put away" and no click change nothing in the app, and it does not come back', async () => {
    for (const id of ['dismiss', undefined]) {
      const r = await due()
      await r.step(60)
      if (id)
        await r.pick(id)
      await r.step(20 * 60)
      expect(r.texts(), String(id)).toEqual([LINE])
      expect(r.writes(), String(id)).toEqual([])
    }
  })
})

describe('a reminder that cannot be said at once', () => {
  it('is held during a game, and said after it with words only and the card', async () => {
    const r = await due()
    r.main({ game: true })
    await r.step(90)
    expect(r.texts()).toEqual([])
    r.main({ game: false })
    await r.step(10)
    expect(r.texts()).toEqual([LINE])
    expect(r.said()[0]!.pose).toBeUndefined()
    expect(r.ids()).toBe('done,later,dismiss')
  })

  it('that you put off is held in the same way', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('later')
    r.main({ game: true })
    await r.step(11 * 60)
    expect(r.texts()).toEqual([LINE])
    r.main({ game: false })
    await r.step(10)
    expect(r.texts()).toEqual([LINE, LINE])
    expect(r.said()[1]!.pose).toBeUndefined()
    expect(r.ids()).toBe('done,dismiss')
  })

  it('is said once when a game ends right around the end of the hold', async () => {
    for (const off of [-1, 5]) {
      const r = await due()
      r.main({ game: true })
      await r.step(at(10, 31) + off - r.time.now())
      r.main({ game: false })
      await r.step(60)
      expect(r.texts(), String(off)).toEqual([LINE])
      expect(r.of('desk.notify'), String(off)).toEqual([])
    }
  })

  it('that WeChat holds becomes a notification, also when a game came between', async () => {
    const r = await inChat()
    r.wechat(true)
    await r.step(at(10, 31) - 5 - r.time.now())
    r.main({ game: true })
    r.main({ game: false })
    await r.step(60)
    expect(r.of('desk.notify')).toHaveLength(1)
    expect(r.texts()).toEqual([])
  })

  it('makes no notification when it was done before the hold ended', async () => {
    const r = await inChat()
    r.wechat(true)
    await r.step(5 * 60)
    r.agenda.reminders = []
    await r.step(28 * 60)
    expect(r.of('desk.notify')).toEqual([])
    expect(r.texts()).toEqual([])
  })

  it('that waited in one line with others is looked at again, one by one', async () => {
    for (const { closeAfter, texts, notices } of [{ closeAfter: 150, texts: ['到点了：浇花'], notices: [] }, { closeAfter: undefined, texts: [], notices: ['浇花'] }]) {
      const two = [todo(), todo({ id: 'B', title: '浇花' })]
      const r = await agendaRig({ items: ['reminders', 'calendar', 'wechat'], agenda: { reminders: two } })
      r.system('lock')
      await r.step(90)
      r.wechat(true)
      r.system('unlock')
      await r.step(70)
      r.agenda.reminders = [two[1]!]
      if (closeAfter !== undefined) {
        await r.step(closeAfter - 70)
        r.wechat(false)
      }
      await r.step(32 * 60)
      expect(r.texts()).toEqual(texts)
      expect(r.card()).toBeUndefined()
      expect(r.of('desk.notify').map(notice => notice.body)).toEqual(notices)
    }
  })

  it('is not said after a game when it was done, deleted, or moved meanwhile', async () => {
    for (const left of [[], [todo({ due: at(15) })]]) {
      const r = await due()
      r.main({ game: true })
      await r.step(90)
      r.agenda.reminders = left
      r.main({ game: false })
      await r.step(30)
      expect(r.texts()).toEqual([])
      expect(r.of('desk.notify')).toEqual([])
    }
  })

  it('after a game of more than 30 minutes is said once, without a notification', async () => {
    const r = await due()
    r.main({ game: true })
    await r.step(40 * 60)
    expect(r.of('desk.notify')).toEqual([])
    r.main({ game: false })
    await r.step(20)
    expect(r.texts()).toEqual([LINE])
    await r.step(60)
    expect(r.texts()).toHaveLength(1)
  })

  it('becomes a notification after 30 minutes with WeChat in front', async () => {
    const r = await inChat()
    r.wechat(true)
    await r.step(32 * 60)
    expect(r.of('desk.notify')).toMatchObject([{ title: '到点了', body: '交报告', reminders: true }])
    r.wechat(false)
    await r.step(30)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toHaveLength(1)
  })

  it('is said after WeChat leaves the front, and then makes no notification', async () => {
    const r = await inChat()
    r.wechat(true)
    await r.step(150)
    r.wechat(false)
    await r.step(32 * 60)
    expect(r.texts()).toEqual([LINE])
    expect(r.of('desk.notify')).toEqual([])
  })

  it('is a notification at once in a meeting, do-not-disturb, or a study timer', async () => {
    for (const set of [{ main: { meeting: true } }, { main: { dnd: true } }, { study: true }, { main: { hidden: true } }]) {
      const r = await agendaRig({ items: ['reminders', 'calendar', 'study'], agenda: { reminders: [todo()] } })
      /** What she says of the reminder. A study timer has its own words. */
      const reminded = (): unknown[] => r.said().filter(line => line.kind === 'todo')
      if (set.main)
        r.main(set.main)
      else
        r.handle({ v: 1, type: 'desk.event', name: 'study-begin', minutes: 25 })
      await r.step(90)
      expect(reminded(), JSON.stringify(set)).toEqual([])
      expect(r.of('desk.notify'), JSON.stringify(set)).toMatchObject([{ body: '交报告' }])
      r.main()
      if (set.study)
        r.handle({ v: 1, type: 'desk.event', name: 'study-stop' })
      await r.step(60)
      expect(reminded()).toEqual([])
    }
  })

  it('is a bubble without sound over a full screen where she is seen', async () => {
    const r = await due()
    r.main({ fullscreen: true })
    await r.step(90)
    expect(r.said()).toMatchObject([{ kind: 'todo', text: LINE, voiced: false, through: true }])
    expect(r.card()).toBeUndefined()
    expect(r.of('desk.notify')).toEqual([])
    r.main()
    await r.step(60)
    expect(r.texts()).toEqual([LINE])
    expect(r.of('desk.notify')).toEqual([])
  })

  it('is a notification at once over a full screen where she is not seen', async () => {
    const r = await due()
    r.main({ fullscreen: true, unseen: true })
    await r.step(90)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toMatchObject([{ body: '交报告' }])
    r.main()
    await r.step(60)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toHaveLength(1)
  })

  it('waits for the end of full screen with the bubble for what is urgent switched off', async () => {
    const r = await agendaRig({ config: { fullscreenBubble: false }, agenda: { reminders: [todo()] } })
    r.main({ fullscreen: true })
    await r.step(90)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toEqual([])
    r.main()
    await r.step(20)
    expect(r.texts()).toEqual([LINE])
    expect(r.of('desk.notify')).toEqual([])
  })

  it('carries the notification that takes its place when her window cannot show it', async () => {
    const r = await due()
    await r.step(60)
    expect(r.said()[0]!.fallback).toEqual({ title: '到点了', body: '交报告', reminders: true })
  })

  it.each(['deleted', 'untimed', 'whole day', 'another past time', 'later'])('says after an unlock only what still has its time: %s', async (change) => {
    const other = todo({ id: 'B', title: '浇花' })
    const r = await agendaRig({ agenda: { reminders: [todo(), other] } })
    r.system('lock')
    await r.step(90)
    const changed = {
      'deleted': [],
      'untimed': [todo({ due: undefined })],
      'whole day': [todo({ allDay: true })],
      'another past time': [todo({ due: at(10) })],
      'later': [todo({ due: at(12) })],
    }[change]!
    r.agenda.reminders = [...changed, other]
    r.system('unlock')
    await r.step(15)
    expect(r.texts()).toEqual(['到点了：浇花'])
  })

  it('retires an untimed occurrence on unlock without blocking a new time', async () => {
    const r = await due()
    r.system('lock')
    await r.step(90)
    r.agenda.reminders = [todo({ due: undefined })]
    r.system('unlock')
    await r.step(15)
    expect(r.texts()).toEqual([])
    expect(r.card()).toBeUndefined()
    expect(r.of('desk.notify')).toEqual([])
    expect(r.stored.ledger?.entries.find(entry => entry.h === h)?.again).toBeUndefined()
    r.agenda.reminders = [todo({ due: at(10, 8) })]
    await r.step(380)
    expect(r.texts()).toEqual([LINE])
    expect(r.ids()).toBe('done,later,dismiss')
  })

  it('is said when the screen is unlocked, with words only and what the app says now', async () => {
    const r = await due()
    r.system('lock')
    await r.step(90)
    expect(r.texts()).toEqual([])
    r.agenda.reminders = [todo({ title: '交最终稿' })]
    r.system('unlock')
    await r.step(15)
    expect(r.texts()).toEqual(['到点了：交最终稿'])
    expect(r.said()[0]!.pose).toBeUndefined()
    expect(r.ids()).toBe('done,later,dismiss')
  })

  it('is said when you come back to the Mac', async () => {
    const r = await due()
    await r.step(90, 600)
    expect(r.texts()).toEqual([])
    await r.step(10)
    expect(r.texts()).toEqual([LINE])
  })

  it('says several that waited as one line without a card, and one that is left with its card', async () => {
    const two = [todo(), todo({ id: 'B', title: '浇花' })]
    const r = await agendaRig({ agenda: { reminders: two } })
    r.system('lock')
    await r.step(90)
    r.system('unlock')
    await r.step(15)
    expect(r.texts()).toEqual(['到点了：交报告 等 2 件'])
    expect(r.card()).toBeUndefined()

    const one = await agendaRig({ agenda: { reminders: two } })
    one.system('lock')
    await one.step(90)
    one.agenda.reminders = [two[1]!]
    one.system('unlock')
    await one.step(15)
    expect(one.texts()).toEqual(['到点了：浇花'])
    expect(one.ids()).toBe('done,later,dismiss')
  })

  it('says nothing when all that waited are gone', async () => {
    const r = await due()
    r.system('lock')
    await r.step(90)
    r.agenda.reminders = []
    r.system('unlock')
    await r.step(30)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toEqual([])
  })

  it('keeps what waited until the next helper tells the list', async () => {
    const r = await due()
    r.system('lock')
    await r.step(90)
    r.agenda.gone()
    r.system('unlock')
    await r.step(30)
    expect(r.texts()).toEqual([])
    r.agenda.push()
    await r.step(5)
    expect(r.texts()).toEqual([LINE])
  })

  it('drops what waited when the access was taken back', async () => {
    const r = await due()
    r.system('lock')
    await r.step(90)
    r.agenda.access = 'denied'
    r.system('unlock')
    await r.step(30)
    expect(r.texts()).toEqual([])
    expect(r.of('desk.notify')).toEqual([])
  })

  it('counts a reminder that is twice in the list one time', async () => {
    const r = await agendaRig({ agenda: { reminders: [todo(), todo()] } })
    r.system('lock')
    await r.step(90)
    r.system('unlock')
    await r.step(15)
    expect(r.texts()).toEqual([LINE])
  })
})

describe('the permission', () => {
  it('takes the item only while the helper has full access, and never asks by itself', async () => {
    for (const access of ['denied', 'undetermined', 'write', 'restricted']) {
      const r = await agendaRig({ agenda: { access, reminders: [todo()] } })
      await r.step(90)
      expect(r.host.running, access).toEqual([])
      expect(r.texts(), access).toEqual([])
      expect(r.agenda.calls.some(args => args.includes('--request')), access).toBe(false)
    }
  })

  it('takes it when the access comes, and gives it back when it goes', async () => {
    // You are asked for the reminders only: the calendar stays as it was.
    const r = await agendaRig({ agenda: { access: 'undetermined', eventAccess: 'undetermined' } })
    r.agenda.access = 'full'
    r.handle({ v: 1, type: 'desk.auth', entity: 'reminders' })
    await r.step(2)
    expect(r.agenda.calls).toContainEqual(['auth', '--request', '--entity', 'reminders'])
    expect(r.host.running).toEqual(['reminders'])
    r.agenda.access = 'denied'
    await r.step(2)
    expect(r.host.running).not.toContain('reminders')
    expect(r.of('desk.running').at(-1)!.items).not.toContain('reminders')
  })

  it('starts the calendar too when the helper tells access to both lists', async () => {
    const r = await agendaRig({ agenda: { access: 'undetermined' } })
    r.agenda.access = 'full'
    r.handle({ v: 1, type: 'desk.auth', entity: 'reminders' })
    await r.step(2)
    expect(r.host.running).toEqual(['reminders', 'calendar'])
  })

  it('writes no title and no id into the log', async () => {
    const r = await due()
    await r.step(60)
    await r.pick('done')
    expect(r.logs()).not.toContain('交报告')
    expect(r.logs()).not.toContain('"A"')
  })
})

/** The watchers in the host: when each speaks, what it says, and what it keeps. */
import { describe, expect, it } from 'vitest'

import { agendaRig, flush } from './agenda-test-support'
import { at, rig } from './test-support'

/** You work at the desk: a key every few seconds, so a line waits until you rest your hands. */
const WORK = 5
const REST = 40
const HELLO = new RegExp('^(おはよう。|……おはよう。|おはよ。……眠そうだね。)$')
const meetingAt = (start: number) => ({ id: 'meeting', title: '组会', start, end: start + 3600 })

describe('the greeting and the return', () => {
  it('greets once after a lock and an unlock, with a wave and in Japanese', () => {
    const t = rig({ now: at(8, 30), items: ['unlock', 'meal'] })
    t.away(120)
    t.pass(5, WORK)
    expect(t.said()).toMatchObject([{ kind: 'greet', pose: 'wave', text: '……早。', voiced: true }])
    expect(t.said()[0]!.japanese).toMatch(HELLO)
    expect(t.stored.state.greetDay).toBe('2026-11-02')
    t.away(120)
    t.pass(30, WORK)
    expect(t.said()).toHaveLength(1)
  })

  it('does not greet again on a day that is already greeted', () => {
    const t = rig({ now: at(8, 30), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' } })
    t.away(120)
    t.pass(5, WORK)
    expect(t.said()).toEqual([])
  })

  it('says "you are back" after 10 minutes, the long one after an hour, and nothing before', () => {
    const t = rig({ now: at(15), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false } })
    t.away(9 * 60)
    t.pass(10, WORK)
    expect(t.said()).toEqual([])
    t.away(11 * 60)
    t.pass(10, WORK)
    t.away(61 * 60)
    t.pass(10, WORK)
    expect(t.texts()).toEqual(['回来了。', '去了一个多小时。'])
    expect(t.said()[0]).toMatchObject({ kind: 'back', pose: 'wave', voiced: false })
  })

  it('counts a return without a lock: you rested 10 minutes and move again', () => {
    const t = rig({ now: at(15), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false } })
    t.pass(10, 11 * 60)
    t.pass(20, 1)
    t.pass(10, WORK)
    expect(t.texts()).toEqual(['回来了。'])
  })

  it('takes a wake without a password as an unlock', () => {
    const t = rig({ now: at(15), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false } })
    t.system('suspend')
    t.time.advance(20 * 60)
    t.system('resume')
    t.pass(20, WORK)
    expect(t.texts()).toEqual(['回来了。'])
  })

  it('does not greet at a wake that shows the lock screen, but at the unlock after it', () => {
    const t = rig({ now: at(8, 30), items: ['unlock', 'meal'] })
    t.system('lock')
    t.system('suspend')
    t.idle(400, true)
    t.time.advance(3600)
    t.system('resume')
    t.time.advance(20)
    expect(t.said()).toEqual([])
    t.idle(1, false)
    t.system('unlock')
    t.pass(10, WORK)
    expect(t.texts()).toHaveLength(1)
  })

  it('does nothing when greet and the return are switched off', () => {
    const t = rig({ now: at(8, 30), items: ['unlock', 'meal'], config: { greet: false, backAfter: 0, backFromOut: false, meal: false } })
    t.away(2 * 3600)
    t.pass(10, WORK)
    expect(t.said()).toEqual([])
  })
})

describe('sitting and bedtime', () => {
  it('says after 50 minutes to stand up, once you rest your hands', () => {
    const t = rig({ now: at(10), items: ['sitting'] })
    t.pass(51 * 60, WORK)
    expect(t.said()).toEqual([])
    t.pass(10, REST)
    expect(t.said()).toMatchObject([{ kind: 'sit', pose: 'stretch' }])
    expect(t.texts()[0]).toMatch(new RegExp('^都坐了 5\\d 分钟了。起来走走？$'))
  })

  it('says it at a change of application too', () => {
    const t = rig({ now: at(10), items: ['sitting'] })
    t.pass(51 * 60, WORK)
    t.host.activated()
    expect(t.said()).toHaveLength(1)
  })

  it('starts the time anew after 5 minutes away', () => {
    const t = rig({ now: at(10), items: ['sitting'] })
    t.pass(40 * 60, WORK)
    t.pass(20, 6 * 60)
    t.pass(40 * 60, WORK)
    t.pass(10, REST)
    expect(t.said()).toEqual([])
  })

  it('doubles the time for the day after a pat on the head', () => {
    const t = rig({ now: at(10), items: ['sitting'] })
    t.pass(51 * 60, WORK)
    t.pass(10, REST)
    expect(t.host.nagged()).toMatchObject({ sit: true })
    t.handle({ v: 1, type: 'desk.event', name: 'head-tap' })
    expect(t.stored.state.sitDouble).toBe('2026-11-02')
    expect(t.host.nagged()).toMatchObject({ sit: false })
    t.pass(90 * 60, WORK)
    t.pass(10, REST)
    expect(t.said()).toHaveLength(1)
    t.pass(20 * 60, WORK)
    t.pass(10, REST)
    expect(t.said()).toHaveLength(2)
  })

  it('brings tea in the first long sitting of the afternoon, and only words the next time', () => {
    const t = rig({ now: at(14), items: ['sitting'] })
    t.pass(51 * 60, WORK)
    t.pass(10, REST)
    expect(t.said()).toMatchObject([{ pose: 'pourTea', text: '红茶好了。起来陪我喝一杯？' }])
    expect(t.stored.state.teaDay).toBe('2026-11-02')
    t.pass(51 * 60, WORK)
    t.pass(10, REST)
    expect(t.said()[1]).toMatchObject({ pose: 'stretch' })
  })

  it('has no tea in the morning', () => {
    const t = rig({ now: at(10), items: ['sitting'] })
    t.pass(51 * 60, WORK)
    t.pass(10, REST)
    expect(t.said()[0]).toMatchObject({ pose: 'stretch' })
  })

  it('starts the time anew after the tea of the menu, and after "move your wrist"', () => {
    for (const name of ['tea', 'sit-reset'] as const) {
      const t = rig({ now: at(10), items: ['sitting'] })
      t.pass(40 * 60, WORK)
      t.handle({ v: 1, type: 'desk.event', name })
      t.pass(40 * 60, WORK)
      t.pass(10, REST)
      expect(t.said(), name).toEqual([])
    }
  })

  it('says nothing with 0 minutes', () => {
    const t = rig({ now: at(10), items: ['sitting'], config: { sitMinutes: 0 } })
    t.pass(3 * 3600, WORK)
    t.pass(10, REST)
    expect(t.said()).toEqual([])
  })

  it('tells you once to go to bed, with the next event', async () => {
    const t = await agendaRig({ now: at(0, 40, 3), items: ['sitting', 'calendar'], config: { sitMinutes: 0, eventLead: 0 }, agenda: { events: [meetingAt(at(10, 0, 3))] } })
    await t.step(12)
    expect(t.said()).toMatchObject([{ kind: 'bedtime', pose: 'watch' }])
    expect(t.texts()).toEqual(['……都 00:40 了。今天 10 点有组会。早点休息吧。'])
    expect(t.stored.state.bedDay).toBe('2026-11-02')
    await t.step(3600)
    expect(t.said()).toHaveLength(1)
  })

  it('tells you to sleep, and not before the bedtime', () => {
    const t = rig({ now: at(0, 10, 3), items: ['sitting'], config: { sitMinutes: 0 } })
    t.pass(15 * 60, WORK)
    expect(t.said()).toEqual([])
    t.pass(10 * 60, WORK)
    expect(t.texts()).toEqual(['……都 00:30 了。早点休息吧。'])
  })

  it('goes by wechat.night of its settings while WeChat is in front', () => {
    const chatting = (wechatNight: boolean): unknown[] => {
      const t = rig({ now: at(0, 40, 3), items: ['sitting', 'wechat'], config: { sitMinutes: 0, wechatNight } })
      t.sense({ kind: 'front', bundle: 'com.tencent.xinWeChat' })
      t.pass(30, WORK)
      return t.said()
    }
    expect(chatting(true)).toHaveLength(1)
    expect(chatting(false)).toEqual([])
  })

  it('keeps the first eligible event within twenty hours before midnight', async () => {
    const t = await agendaRig({ now: at(23, 40), items: ['sitting', 'calendar'], config: { bedtime: '23:30', eventLead: 0 }, agenda: { events: [
      { id: 'a', start: at(23, 30), end: at(23, 35) },
      { id: 'b', start: at(0, 0, 3), end: at(23, 0, 3), allDay: true },
      meetingAt(at(10, 0, 3)),
      { id: 'e', start: at(12, 0, 3), end: at(13, 0, 3) },
    ] } })
    await t.step(10)
    expect(t.texts()).toEqual(['……都 23:40 了。明天 10 点有组会。早点休息吧。'])
  })

  it.each(['changed', 'started', 'reversed', 'midnight', 'stale', 'outside'])('drops the schedule while waiting: %s', async (mode) => {
    // From 23:59:48 the 13 seconds of typing below end after midnight.
    const now = mode === 'midnight' ? at(23, 59, 1, 48) : at(0, 40)
    const start = mode === 'started' ? now + 12 : mode === 'outside' ? at(21) : at(10)
    const end = mode === 'reversed' ? start - 1 : start + 3600
    const t = rig({ now, items: ['sitting', 'calendar'], config: { bedtime: '23:30', eventLead: 0 }, agenda: { events: [{ ...meetingAt(start), end }] } })
    // You type when the read comes back, so the line waits.
    t.idle(0)
    await flush()
    t.pass(6, 0)
    expect(t.said()).toEqual([])
    if (mode === 'changed')
      t.handle({ v: 1, type: 'desk.calendar' })
    if (mode === 'stale') {
      // A game holds the line for longer than the list stays good.
      t.main({ game: true })
      t.pass(300, WORK)
      t.main()
    }
    else {
      t.pass(7, 0)
    }
    await flush()
    t.pass(6, WORK)
    const clock = mode === 'midnight' ? '00:00' : mode === 'stale' ? '00:45' : '00:40'
    expect(t.texts()).toEqual([`……都 ${clock} 了。早点休息吧。`])
  })

  it.each(['off', 'muted', 'window', 're-enabled'])('does not spend a waiting bedtime reminder after %s', (mode) => {
    const t = rig({ now: mode === 'window' ? at(4, 59, 2, 48) : at(0, 40), items: ['sitting'] })
    t.pass(13, 0)
    expect(t.of('desk.log')).toContainEqual(expect.objectContaining({ event: 'wait', kind: 'bedtime' }))
    if (mode !== 'window')
      t.handle({ v: 1, type: 'desk.config', config: mode === 'muted' ? { lineOverrides: { bedtime: '-' } } : { bedtime: '' } })
    if (mode === 're-enabled')
      t.handle({ v: 1, type: 'desk.config', config: { bedtime: '00:30' } })
    t.pass(5, WORK)
    expect(t.said()).toEqual([])
    expect(t.stored.state.bedDay).toBeUndefined()
  })
})

describe('meals', () => {
  it('asks what you ate when you come back from a long break in the meal time', () => {
    const t = rig({ now: at(12, 30), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false } })
    t.away(45 * 60)
    t.pass(5, WORK)
    expect(t.said()).toMatchObject([{ kind: 'meal', pose: 'wave', text: '回来了。吃的什么？' }])
    expect(t.stored.state['meal.lunch']).toBe('2026-11-02')
  })

  it('asks about lunch with a tray after the meal time, when you took no break', () => {
    const t = rig({ now: at(13, 31), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' } })
    t.pass(20, REST)
    expect(t.said()).toMatchObject([{ kind: 'meal', pose: 'tray', text: '……午饭呢？' }])
    expect(t.stored.state['meal.lunch']).toBe('2026-11-02')
    expect(t.host.nagged()).toMatchObject({ meal: true })
    t.pass(3600, REST)
    expect(t.said()).toHaveLength(1)
  })

  it('does not ask after a break of 20 minutes in the meal time', () => {
    const t = rig({ now: at(12), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02' }, config: { backFromOut: false, backAfter: 0 } })
    t.away(25 * 60)
    t.time.advance(at(13, 40) - t.time.now())
    t.pass(60, REST)
    expect(t.texts()).not.toContain('……午饭呢？')
  })

  it('does not ask on a day that is already asked', () => {
    const t = rig({ now: at(13, 31), items: ['unlock', 'meal'], state: { greetDay: '2026-11-02', 'meal.lunch': '2026-11-02' } })
    t.pass(60, REST)
    expect(t.said()).toEqual([])
  })
})

describe('the battery', () => {
  it('says 20 and 10 percent on the way down, and that the power came', () => {
    const t = rig({ items: ['battery'] })
    t.host.battery(25, false)
    expect(t.said()).toEqual([])
    t.host.battery(20, false)
    t.pass(10, REST)
    t.host.battery(10, false)
    t.pass(10, REST)
    t.host.battery(10, true)
    t.pass(10, REST)
    expect(t.said().map(line => [line.kind, line.pose, line.text])).toEqual([
      ['battery', 'akimbo', '电量 20%。去插电。'],
      ['battery10', 'akimbo', '10% 了，再不插就关机了。'],
      ['battery', 'plugRed', '……接上了。'],
    ])
  })

  it('shows green at more than 20 percent, and only words for a second plug within a minute', () => {
    const t = rig({ items: ['battery'] })
    t.host.battery(80, false)
    t.host.battery(80, true)
    t.pass(10, REST)
    t.host.battery(80, false)
    t.host.battery(80, true)
    t.pass(10, REST)
    t.time.advance(61)
    t.host.battery(80, false)
    t.host.battery(80, true)
    t.pass(10, REST)
    expect(t.said().map(line => line.pose)).toEqual(['plugGreen', undefined, 'plugGreen'])
  })

  it('says nothing when it is switched off', () => {
    const t = rig({ items: ['battery'], config: { battery: false } })
    t.host.battery(25, false)
    t.host.battery(9, false)
    expect(t.said()).toEqual([])
  })
})

describe('the network', () => {
  /** The probe answers in a promise. */
  const settle = async (t: ReturnType<typeof rig>, seconds: number): Promise<void> => {
    t.pass(seconds, REST)
    await Promise.resolve()
    await Promise.resolve()
  }

  it('says that it is down after 5 seconds, and that it is back', async () => {
    const t = rig({ items: ['net'] })
    t.net.online = false
    t.net.up = false
    await settle(t, 11)
    expect(t.said()).toMatchObject([{ kind: 'net', pose: 'netDown', text: '网断了。' }])
    t.net.online = true
    t.net.up = true
    await settle(t, 11)
    expect(t.said()[1]).toMatchObject({ pose: 'netUp', text: '网好了。' })
  })

  it('gives only words for a second drop within a minute', async () => {
    const t = rig({ items: ['net'] })
    for (const up of [false, true, false]) {
      t.net.online = up
      t.net.up = up
      await settle(t, 11)
    }
    expect(t.said().map(line => line.pose)).toEqual(['netDown', 'netUp', undefined])
  })

  it('does not count a drop that is over within 5 seconds', async () => {
    const t = rig({ items: ['net'] })
    t.net.online = false
    t.net.up = false
    await settle(t, 6)
    t.net.online = true
    t.net.up = true
    await settle(t, 20)
    expect(t.said()).toEqual([])
  })

  it('makes no request during a game, and looks again after it', async () => {
    const t = rig({ items: ['net'] })
    t.main({ game: true })
    t.net.online = false
    t.net.up = false
    await settle(t, 30)
    expect(t.net.probes).toBe(0)
    t.main({ game: false })
    await settle(t, 11)
    expect(t.net.probes).toBe(1)
    expect(t.texts()).toEqual(['网断了。'])
  })
})

describe('the reasons to be quiet', () => {
  it('keeps her quiet in a meeting, and lets her speak again after it', () => {
    const t = rig({ items: ['battery'] })
    t.host.battery(25, false)
    t.main({ meeting: true })
    t.host.battery(20, false)
    expect(t.said()).toEqual([])
    t.main({ meeting: false })
    t.host.battery(20, true)
    expect(t.texts()).toEqual(['……接上了。'])
  })

  it('keeps the battery line during a game and says it after, without an action', () => {
    const t = rig({ items: ['battery'] })
    t.host.battery(25, false)
    t.main({ game: true })
    t.host.battery(20, false)
    t.pass(30, REST)
    expect(t.said()).toEqual([])
    t.main({ game: false })
    t.pass(10, REST)
    expect(t.said()).toMatchObject([{ kind: 'battery', text: '电量 20%。去插电。' }])
    expect(t.said()[0]!.pose).toBeUndefined()
  })

  it('waits while she is held', () => {
    const t = rig({ items: ['battery'] })
    t.main({ held: true })
    t.host.battery(25, false)
    t.host.battery(20, false)
    t.pass(10, REST)
    expect(t.said()).toEqual([])
    t.main({ held: false })
    t.pass(10, REST)
    expect(t.texts()).toEqual(['电量 20%。去插电。'])
  })

  it('counts the lines that the sender of `desk.spent` says into the cap of the hour', () => {
    const t = rig({ items: ['battery'] })
    for (let i = 0; i < 3; i++)
      t.handle({ v: 1, type: 'desk.spent', kind: 'download' })
    t.host.battery(25, false)
    t.host.battery(20, false)
    t.pass(10, REST)
    expect(t.said()).toEqual([])
    expect(t.of('desk.log')).toContainEqual(expect.objectContaining({ event: 'skip', kind: 'battery', why: 'cap' }))
  })

  it('takes a changed line and a new cap from the settings, and keeps them', () => {
    const t = rig({ items: ['battery'] })
    t.handle({ v: 1, type: 'desk.config', config: { lineOverrides: { 'battery.20': '该充电了。' } } })
    t.host.battery(25, false)
    t.host.battery(20, false)
    expect(t.texts()).toEqual(['该充电了。'])
    expect(t.stored.config).toEqual({ lineOverrides: { 'battery.20': '该充电了。' } })
    expect(t.saves).toBeGreaterThan(0)
  })
})

describe('one watcher that fails', () => {
  it('is stopped alone, with one log line that has no words of the error', () => {
    const t = rig({ items: ['battery', 'sitting'] })
    t.stored.state = new Proxy({}, {
      get: () => {
        throw new TypeError('SENTINEL')
      },
    })
    t.pass(20, REST)
    expect(t.host.running).toEqual(['battery'])
    expect(t.of('desk.log').filter(line => line.event === 'watcher-failed')).toMatchObject([{ watcher: 'sitting', error: 'TypeError' }])
    expect(t.of('desk.running').at(-1)).toMatchObject({ items: ['battery'] })
    expect(JSON.stringify(t.sent)).not.toContain('SENTINEL')
    t.host.battery(25, false)
    t.host.battery(20, false)
    t.pass(10, REST)
    expect(t.texts()).toEqual(['电量 20%。去插电。'])
  })
})

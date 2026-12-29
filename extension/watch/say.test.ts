/**
 * The way out of a line: waiting, keeping, and catching up. The cases of `backlog_spec.lua` that do not
 * need the calendar, ported one by one.
 */
import { describe, expect, it } from 'vitest'

import type { Flags } from './gate'
import type { Spoken } from './say'

import { Gate } from './gate'
import { Lines } from './lines'
import { Speaker } from './say'
import { at, FakeTime } from './test-support'

function speaker() {
  const time = new FakeTime(at(10))
  const flags: Flags = {}
  const said: Array<Spoken & { at: number }> = []
  const log: string[] = []
  const lines = new Lines()
  const way = new Speaker({
    time,
    gate: new Gate(3),
    lines,
    flags: () => flags,
    speak: () => false,
    emit: line => said.push({ ...line, at: time.now() }),
    log: (event, fields) => log.push([event, fields.kind, fields.why].filter(Boolean).join(' ')),
  })
  /** As the host does it: a game that ends brings what was kept. */
  const game = (on: boolean): void => {
    if (on)
      way.wake()
    flags.game = on
    if (!on)
      way.flush()
  }
  const chat = (open: boolean): void => {
    flags.chatOpen = open
    flags.busy = open
    if (!open)
      time.after(2, () => way.flush())
  }
  const count = (kind?: string): number => said.filter(line => kind === undefined || line.kind === kind).length
  return { time, way, flags, said, log, lines, game, chat, count }
}

describe('what is kept during a game and said after it', () => {
  it('stays when you go back into the game within 2 seconds, and is said once after it', () => {
    const t = speaker()
    t.game(true)
    t.way.say('battery10', 'akimbo', t.lines.battery(10))
    expect(t.way.held).toBe(1)
    t.game(false)
    t.time.advance(1)
    t.game(true)
    t.time.advance(30)
    expect(t.count()).toBe(0)
    expect(t.way.held).toBeGreaterThanOrEqual(1)
    t.game(false)
    t.time.advance(30)
    expect(t.count('battery10')).toBe(1)
    t.way.flush()
    t.time.advance(30)
    expect(t.count('battery10')).toBe(1)
  })

  it('keeps the second line when the game comes back in the gap after the first', () => {
    const t = speaker()
    t.game(true)
    t.way.say('battery10', 'akimbo', t.lines.battery(10))
    t.way.say('sit', undefined, t.lines.sit(60))
    t.game(false)
    t.time.advance(4)
    expect(t.count('battery10')).toBe(1)
    t.game(true)
    t.time.advance(30)
    expect(t.count('sit')).toBe(0)
    t.game(false)
    t.time.advance(30)
    expect(t.count('sit')).toBe(1)
    expect(t.count('battery10')).toBe(1)
  })

  it('does not say what is over by then', () => {
    const t = speaker()
    t.game(true)
    t.way.say('battery10', 'akimbo', t.lines.battery(10))
    t.game(false)
    t.time.advance(1)
    t.game(true)
    t.time.advance(700)
    t.game(false)
    t.time.advance(30)
    expect(t.count()).toBe(0)
  })

  it('keeps all three when the game comes back after 1 second, and says each once', () => {
    const t = speaker()
    t.game(true)
    t.way.say('battery10', 'akimbo', t.lines.battery(10))
    t.way.say('sit', undefined, t.lines.sit(60))
    t.way.say('download', undefined, '下好了：a.zip。点我一下在访达里打开。')
    t.game(false)
    t.time.advance(1)
    t.game(true)
    t.time.advance(30)
    expect(t.way.held).toBe(3)
    t.game(false)
    t.time.advance(120)
    expect([t.count('battery10'), t.count('sit'), t.count('download')]).toEqual([1, 1, 1])
  })

  it('says two in one go, and the third 30 seconds later', () => {
    const t = speaker()
    t.game(true)
    t.way.say('battery10', 'akimbo', t.lines.battery(10))
    t.way.say('sit', undefined, t.lines.sit(60))
    t.way.say('download', undefined, '下好了：a.zip。点我一下在访达里打开。')
    t.game(false)
    t.time.advance(100)
    expect(t.count()).toBe(3)
    expect(t.said[1]!.at - t.said[0]!.at).toBeLessThan(30)
    expect(t.said[2]!.at - t.said[1]!.at).toBeGreaterThanOrEqual(30)
  })

  it('says only the words later: no action', () => {
    const t = speaker()
    t.game(true)
    t.way.say('download', 'download', '下好了：a.zip。点我一下在访达里打开。')
    t.way.say('battery', 'plugRed', t.lines.battery('ac'))
    t.time.advance(60)
    expect(t.count()).toBe(0)
    t.game(false)
    t.time.advance(60)
    expect([t.count('download'), t.count('battery')]).toEqual([1, 1])
    expect(t.said.map(line => line.pose)).toEqual([undefined, undefined])
  })

  it('gives no action when WeChat came in front before the catch-up', () => {
    const t = speaker()
    t.game(true)
    t.way.say('download', 'download', '下好了：a.zip。点我一下在访达里打开。')
    t.game(false)
    t.flags.wechat = true
    t.time.advance(10)
    t.flags.wechat = false
    t.way.flush()
    t.time.advance(30)
    expect(t.count('download')).toBe(1)
    expect(t.said[0]!.pose).toBeUndefined()
  })

  it('gives the action when it is said at once', () => {
    const t = speaker()
    t.way.say('battery', 'plugRed', t.lines.battery('ac'))
    t.time.advance(30)
    expect(t.said[0]!.pose).toBe('plugRed')
  })
})

describe('what waits for the chat card', () => {
  it('is kept after a minute, and said without an action when the card closes', () => {
    const t = speaker()
    t.chat(true)
    t.way.say('download', 'download', '下好了：a.zip。点我一下在访达里打开。')
    t.time.advance(70)
    expect(t.way.held).toBe(1)
    t.chat(false)
    t.time.advance(30)
    expect(t.count('download')).toBe(1)
    expect(t.said[0]!.pose).toBeUndefined()
  })

  it('does not keep the network line, which is over by then', () => {
    const t = speaker()
    t.chat(true)
    t.way.say('net', undefined, t.lines.net(false))
    t.time.advance(96)
    t.chat(false)
    t.time.advance(100)
    expect(t.count()).toBe(0)
    expect(t.way.held).toBe(0)
  })

  it('does not catch up an older line after a newer one of the kind was said', () => {
    const t = speaker()
    t.chat(true)
    t.way.say('sit', undefined, t.lines.sit(50))
    t.time.advance(66)
    expect(t.way.held).toBe(1)
    t.chat(false)
    t.way.say('sit', undefined, t.lines.sit(55))
    expect(t.count('sit')).toBe(1)
    t.time.advance(130)
    expect(t.count('sit')).toBe(1)
    expect(t.said[0]!.text).toContain('55')
    expect(t.way.held).toBe(0)
  })
})

describe('what is dropped', () => {
  it('is what waits a minute while you hold her or the launcher is open', () => {
    const t = speaker()
    t.flags.busy = true
    t.way.say('sit', undefined, t.lines.sit(50))
    t.time.advance(186)
    expect(t.way.held).toBe(0)
    t.flags.busy = false
    t.way.flush()
    t.time.advance(100)
    expect(t.count()).toBe(0)
  })

  it('is what comes while a window is full screen', () => {
    const t = speaker()
    t.flags.fullscreen = true
    t.way.say('sit', undefined, t.lines.sit(50))
    expect(t.way.held).toBe(0)
    t.flags.fullscreen = false
    t.way.flush()
    t.time.advance(100)
    expect(t.count()).toBe(0)
  })

  it('is what comes in a meeting: not kept for after it', () => {
    const t = speaker()
    t.flags.meeting = true
    t.way.say('sit', undefined, t.lines.sit(50))
    expect(t.way.held).toBe(0)
    t.flags.meeting = false
    t.way.flush()
    t.time.advance(100)
    expect(t.count()).toBe(0)
  })
})

describe('the gap between two lines', () => {
  it('is 6 seconds, except for a line that answers you', () => {
    const t = speaker()
    t.way.say('battery10', 'akimbo', t.lines.battery(10))
    t.way.say('weather', undefined, '晴。', { voiced: true })
    expect(t.said.map(line => line.at)).toEqual([at(10), at(10)])
    t.way.say('back', undefined, t.lines.back(60))
    t.time.advance(10)
    expect(t.said[2]!.at - at(10)).toBe(6)
  })

  it('counts a line that Hammerspoon said', () => {
    const t = speaker()
    for (let i = 0; i < 3; i++)
      t.way.spent('download')
    t.way.say('back', undefined, t.lines.back(60))
    t.time.advance(120)
    expect(t.count()).toBe(0)
    expect(t.log).toContain('skip back cap')
  })

  it('logs the kind and the reason, never the text', () => {
    const t = speaker()
    t.way.say('outBack', 'wave', t.lines.outBack({ title: 'SENTINEL', start: 0 }))
    t.flags.fullscreen = true
    t.way.say('meal', undefined, 'SENTINEL')
    expect(t.log).toEqual(['say outBack', 'skip meal fullscreen'])
  })
})

it('still uses refreshed local text on a non-calendar recheck timeout', () => {
  const t = speaker()
  let text = 'first'
  t.way.say('todo', undefined, text, { recheck: () => {}, retext: () => text })
  text = 'updated'
  t.time.advance(5)
  expect(t.said.map(line => line.text)).toEqual(['updated'])
})

it('runs a turn-only check after the gap even without requireFresh', () => {
  const t = speaker()
  t.way.spent('download')
  let checks = 0
  t.way.say('osuDone', undefined, '原文', {
    checkAtTurn: true,
    recheck: (done) => {
      checks++
      done('更新')
    },
  })
  expect(checks).toBe(0)
  t.time.advance(6)
  expect(checks).toBe(1)
  expect(t.said.map(line => line.text)).toEqual(['更新'])
})

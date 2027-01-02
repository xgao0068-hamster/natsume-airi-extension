/**
 * The watchers of the second part: game, apps, meeting, volume, screen, and focus. The cases of
 * `apps_spec.lua` and of the volume, screen, and gesture parts of `sysact_spec.lua` are here.
 */
import type { DeskItem } from '../shared/desk'
import type { RigOptions } from './test-support'

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import { pickVolume, volumeLevel } from './observers/volume'
import { isGame } from './observers/game'
import { focusOn, parseFact, watchFocusFile } from './system'
import { rig } from './test-support'

const front = (bundle?: string, category?: string) => ({ kind: 'front' as const, ...(bundle ? { bundle } : {}), ...(category ? { category } : {}) })
const meeting = (camera: boolean) => ({ kind: 'meeting' as const, camera })
/** The applications that use the microphone, as `natsume-sense --audio` says. */
const recording = (...input: string[]) => ({ kind: 'audio' as const, output: [], input })
const volume = (level: number, muted = false, reset = false) => ({ kind: 'volume' as const, volume: level, muted, reset })
const theme = (dark: boolean) => ({ kind: 'theme' as const, dark })
const focus = (on: boolean) => ({ kind: 'focus' as const, on })

const TERMINAL = 'com.apple.Terminal'
const FINDER = 'com.apple.finder'
const PLAYER = 'com.colliderli.iina'

const run = (items: DeskItem[], options: RigOptions = {}) => rig({ items, ...options })

describe('a game in front', () => {
  it('is osu!, or an application that says that it is a game', () => {
    expect(isGame('sh.ppy.osu.lazer', undefined)).toBe(true)
    expect(isGame('com.example.x', 'public.app-category.action-games')).toBe(true)
    expect(isGame('dev.warp.Warp-Stable', 'public.app-category.developer-tools')).toBe(false)
    expect(isGame(undefined, undefined)).toBe(false)
  })

  it('asks her to be quiet and tells the main side, once for each change', () => {
    const t = run(['game'])
    t.sense(front('com.example.x', 'public.app-category.board-games'))
    t.sense(front('com.example.x', 'public.app-category.board-games'))
    expect(t.quiets()).toEqual(['game:true'])
    expect(t.state()).toEqual({ game: true })
    t.sense(front(FINDER))
    expect(t.quiets()).toEqual(['game:true', 'game:false'])
    expect(t.state()).toEqual({ game: false })
  })

  it('keeps a line during the game and says it after it', () => {
    const t = run(['game', 'battery'])
    t.host.battery(30, false)
    t.sense(front('sh.ppy.osu.lazer'))
    t.host.battery(19, false)
    t.pass(20)
    expect(t.texts()).toEqual([])
    t.sense(front(FINDER))
    t.pass(5)
    expect(t.texts()).toHaveLength(1)
  })

  it('takes the game of the main side when this watcher does not run', () => {
    const t = run(['battery'])
    t.host.battery(30, false)
    t.main({ game: true })
    t.host.battery(19, false)
    expect(t.texts()).toEqual([])
    expect(t.state()).toEqual({})
  })
})

describe('the application in front', () => {
  it('holds her lines in a quiet application, lets them go outside it, and holds them again', () => {
    const t = run(['apps'])
    t.sense(front(TERMINAL))
    expect(t.state()).toEqual({ appQuiet: true, appMore: false })
    t.sense(front(FINDER))
    expect(t.state()).toEqual({ appQuiet: false, appMore: false })
    t.sense(front(TERMINAL))
    expect(t.state()).toEqual({ appQuiet: true, appMore: false })
    // It quit, and the sensor reports what is in front after it.
    t.sense(front(FINDER))
    expect(t.state()).toEqual({ appQuiet: false, appMore: false })
  })

  it('says after the quiet application what it held', () => {
    const t = run(['apps', 'battery'])
    t.host.battery(30, false)
    t.sense(front(TERMINAL))
    t.host.battery(19, false)
    expect(t.texts()).toEqual([])
    t.sense(front(FINDER))
    t.pass(5)
    expect(t.texts()).toHaveLength(1)
  })

  it('takes changed settings at once', () => {
    const t = run(['apps'])
    t.sense(front(PLAYER))
    expect(t.state()).toEqual({ appQuiet: false, appMore: true })
    t.handle({ v: 1, type: 'desk.config', config: { appModes: { [PLAYER]: 'quiet' } } })
    expect(t.state()).toEqual({ appQuiet: true, appMore: false })
    t.handle({ v: 1, type: 'desk.config', config: { appModes: { [PLAYER]: 'quiet' }, perApp: false } })
    expect(t.state()).toEqual({ appQuiet: false, appMore: false })
  })

  it('does not take a name that every object has for a mode', () => {
    const t = run(['apps'])
    t.sense(front('constructor'))
    expect(t.state()).toEqual({ appQuiet: false, appMore: false })
  })
})

describe('a meeting', () => {
  it('bows, says a line, goes, and comes back with a line', () => {
    const t = run(['meeting'])
    t.sense(meeting(true))
    t.pass(2)
    expect(t.texts()).toEqual([])
    t.pass(1)
    expect(t.texts()).toEqual(['……我先躲开。'])
    expect(t.said()[0]).toMatchObject({ kind: 'meeting', pose: 'bow' })
    expect(t.state()).toEqual({ meeting: true })
    expect(t.quiets()).toEqual([])
    t.pass(3)
    expect(t.quiets()).toEqual(['meeting:true'])
    t.sense(meeting(false))
    t.pass(3)
    expect(t.quiets()).toEqual(['meeting:true', 'meeting:false'])
    expect(t.state()).toEqual({ meeting: false })
    t.pass(10)
    expect(t.texts()).toEqual(['……我先躲开。', '开完了？'])
  })

  it('does nothing for a camera that is on for less than 3 seconds', () => {
    const t = run(['meeting'])
    t.sense(meeting(true))
    t.pass(2)
    t.sense(meeting(false))
    t.pass(10)
    expect(t.texts()).toEqual([])
    expect(t.state()).toEqual({ meeting: false })
  })

  it.each([
    ['us.zoom.xos', 'zoom'],
    ['com.microsoft.teams2', 'teams'],
    ['com.apple.avconferenced', 'facetime'],
    ['com.tencent.meeting', 'tencent-meeting'],
    ['com.electron.lark', 'feishu'],
    ['com.google.Chrome', 'browser'],
    ['com.apple.WebKit.GPU', 'browser'],
  ])('takes %s that uses the microphone for a meeting', (id, category) => {
    const t = run(['meeting'])
    t.sense(recording(id))
    t.pass(3)
    expect(t.state()).toEqual({ meeting: true })
    expect(t.of('desk.log')).toContainEqual(expect.objectContaining({ event: 'mic-app', why: category }))
    t.sense(recording())
    t.pass(3)
    expect(t.state()).toEqual({ meeting: false })
  })

  // A meeting application that is only open says nothing here: it does not use the microphone.
  it('is no meeting while another program records, or her own listening, or WeChat', () => {
    const t = run(['meeting'])
    t.sense(recording('com.example.recorder', 'com.tencent.xinWeChat', 'com.bilibili.bilibiliPC'))
    t.pass(10)
    expect(t.state()).toEqual({ meeting: false })
    expect(t.texts()).toEqual([])
    expect(t.of('desk.log').filter(line => line.event.startsWith('mic-')).map(line => [line.event, line.why])).toEqual([
      ['mic-unknown', 'com.example.recorder'],
      ['mic-app', 'wechat'],
      ['mic-unknown', 'com.bilibili.bilibiliPC'],
    ])
  })

  // Muted in the application: it still holds the microphone, and only other things change.
  it('stays while the application holds the microphone, and a camera keeps it without', () => {
    const t = run(['meeting'])
    t.sense(recording('us.zoom.xos'))
    t.pass(8)
    t.sense({ ...recording('us.zoom.xos'), output: ['us.zoom.xos'] })
    t.pass(60)
    expect(t.state()).toEqual({ meeting: true })
    t.sense(meeting(true))
    t.sense(recording())
    t.pass(60)
    expect(t.state()).toEqual({ meeting: true })
    t.sense(meeting(false))
    t.pass(3)
    expect(t.state()).toEqual({ meeting: false })
  })

  it('does not start the wait again for another change of the sound', () => {
    const t = run(['meeting'])
    t.sense(recording('us.zoom.xos'))
    t.pass(2)
    t.sense({ ...recording('us.zoom.xos', 'com.example.recorder'), output: ['com.example.player'] })
    t.pass(1)
    expect(t.state()).toEqual({ meeting: true })
  })

  it('says nothing else in a meeting, and does not say it later', () => {
    const t = run(['meeting', 'battery'])
    t.host.battery(30, false)
    t.sense(meeting(true))
    t.pass(8)
    t.host.battery(19, false)
    t.sense(meeting(false))
    t.pass(60)
    expect(t.texts()).toEqual(['……我先躲开。', '开完了？'])
  })

  it('leaves her as she is when you hid her', () => {
    const t = run(['meeting'])
    t.main({ hidden: true, userHidden: true })
    t.sense(meeting(true))
    t.pass(10)
    t.sense(meeting(false))
    t.pass(10)
    expect(t.texts()).toEqual([])
    expect(t.quiets()).toEqual([])
  })

  it('goes without a line in full screen', () => {
    const t = run(['meeting'])
    t.main({ fullscreen: true })
    t.sense(meeting(true))
    t.pass(10)
    expect(t.texts()).toEqual([])
    expect(t.quiets()).toEqual(['meeting:true'])
  })

  it('has no line at the end when you called her out during it', () => {
    const t = run(['meeting'])
    t.sense(meeting(true))
    t.pass(8)
    t.handle({ v: 1, type: 'desk.event', name: 'shown' })
    t.sense(meeting(false))
    t.pass(10)
    expect(t.texts()).toEqual(['……我先躲开。'])
  })

  it('does not go when you called her before she was gone', () => {
    const t = run(['meeting'])
    t.sense(meeting(true))
    t.pass(3)
    t.handle({ v: 1, type: 'desk.event', name: 'shown' })
    t.pass(10)
    expect(t.quiets()).toEqual([])
  })

  it('only tells the main side when hiding in a meeting is switched off', () => {
    const t = run(['meeting'], { config: { meeting: false } })
    t.sense(meeting(true))
    t.pass(10)
    expect(t.state()).toEqual({ meeting: true })
    expect(t.texts()).toEqual([])
    expect(t.quiets()).toEqual([])
  })

  it('can be checked without a camera', () => {
    const t = run(['meeting'])
    t.handle({ v: 1, type: 'desk.event', name: 'meeting-test-on' })
    expect(t.state()).toEqual({ meeting: true })
    t.handle({ v: 1, type: 'desk.event', name: 'meeting-test-off' })
    expect(t.state()).toEqual({ meeting: false })
  })
})

describe('do-not-disturb', () => {
  it('hides her while the file says on, and says nothing then', () => {
    const t = run(['focus', 'battery'])
    t.host.battery(30, false)
    t.sense(focus(true))
    expect(t.quiets()).toEqual(['dnd:true'])
    expect(t.state()).toEqual({ focus: true })
    t.host.battery(19, false)
    t.sense(focus(false))
    t.pass(60)
    expect(t.quiets()).toEqual(['dnd:true', 'dnd:false'])
    expect(t.texts()).toEqual([])
  })

  it('does nothing when it is switched off, also while it is on', () => {
    const t = run(['focus'])
    t.sense(focus(true))
    t.handle({ v: 1, type: 'desk.config', config: { focus: false } })
    expect(t.quiets()).toEqual(['dnd:true', 'dnd:false'])
    expect(t.state()).toEqual({ focus: false })
  })

  it('reads on only from a file that starts with on', () => {
    expect([focusOn('on\n'), focusOn('  on'), focusOn('off'), focusOn(''), focusOn(undefined)]).toEqual([true, true, false, false, false])
  })

  it('follows the file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-focus-'))
    const file = join(dir, 'focus')
    const seen: boolean[] = []
    const stop = watchFocusFile(file, on => seen.push(on), () => {})
    expect(seen).toEqual([false])
    await writeFile(file, 'on\n')
    await vi.waitFor(() => expect(seen).toEqual([false, true]))
    await rm(file)
    await vi.waitFor(() => expect(seen).toEqual([false, true, false]))
    stop()
    await rm(dir, { recursive: true, force: true })
  })
})

describe('the volume', () => {
  it('picks a gesture by the direction and by the volume you stopped at', () => {
    const pick = (from: number | undefined, to: number, wasMuted = false, muted = false) => pickVolume({ volume: from, muted: wasMuted }, { volume: to, muted })
    expect(pick(30, 50)).toBe('volUpMid')
    expect(pick(80, 20)).toBe('volDownLow')
    expect(pick(50, 90)).toBe('volUpHigh')
    expect(pick(70, 66.5)).toBe('volDownMid')
    expect(pick(40, 40.5)).toBeUndefined()
    expect(pick(40, 60, false, true)).toBe('mute')
    expect(pick(40, 60, true, true)).toBeUndefined()
    expect(pick(40, 40, true, false)).toBe('unmute')
    expect(pick(undefined, 50)).toBeUndefined()
    expect([volumeLevel(33), volumeLevel(34), volumeLevel(67)]).toEqual(['Low', 'Mid', 'High'])
  })

  it('counts presses in a row once, one second after the last', () => {
    const t = run(['volume'])
    t.sense(volume(30, false, true))
    t.sense(volume(40))
    t.pass(0.5)
    t.sense(volume(55))
    expect(t.acts()).toEqual([])
    t.pass(2)
    expect(t.acts()).toEqual(['volUpMid'])
  })

  it('does not compare two devices, and does nothing when it is switched off', () => {
    const t = run(['volume'])
    t.sense(volume(30, false, true))
    t.sense(volume(90, false, true))
    t.pass(3)
    expect(t.acts()).toEqual([])
    t.handle({ v: 1, type: 'desk.config', config: { volume: false } })
    t.sense(volume(20))
    t.pass(3)
    expect(t.acts()).toEqual([])
  })
})

describe('the screen', () => {
  it('dims with the dark appearance and blinks with the light one, each once a minute', () => {
    const t = run(['screen'])
    t.sense(theme(true))
    t.sense(theme(false))
    t.sense(theme(true))
    expect(t.acts()).toEqual(['screenDim', 'screenBright'])
    t.pass(61)
    t.sense(theme(true))
    expect(t.acts()).toEqual(['screenDim', 'screenBright', 'screenDim'])
    t.handle({ v: 1, type: 'desk.config', config: { screen: false } })
    t.pass(61)
    t.sense(theme(false))
    expect(t.acts()).toHaveLength(3)
  })

  it('shades her eyes after an unlock at which she says nothing', () => {
    const t = run(['unlock', 'meal', 'screen'], { state: { greetDay: '2026-11-02' } })
    t.away(60)
    t.pass(1)
    expect(t.acts()).toEqual([])
    t.pass(2)
    expect(t.acts()).toEqual(['screenBright'])
    // Long enough for "you are back": the line has its own wave.
    t.pass(61)
    t.away(11 * 60)
    t.pass(10)
    expect(t.acts()).toEqual(['screenBright'])
  })

  it('does not shade her eyes at the greeting of the morning', () => {
    const t = run(['unlock', 'meal', 'screen'])
    t.away(60)
    t.pass(10)
    expect(t.acts()).toEqual([])
  })
})

describe('a gesture without a line', () => {
  it.each([
    ['a meeting', { meeting: true }],
    ['a game', { game: true }],
    ['do-not-disturb', { dnd: true }],
    ['full screen', { fullscreen: true }],
    ['she is hidden', { hidden: true }],
  ])('is not made in %s, and does not use up the minute', (_name, flags) => {
    const t = run(['screen'])
    t.main(flags)
    t.sense(theme(true))
    expect(t.acts()).toEqual([])
    t.main()
    t.sense(theme(true))
    expect(t.acts()).toEqual(['screenDim'])
  })

  it('is not made in a quiet application, and is made while you type, without counting for the hour', () => {
    const t = run(['screen', 'apps', 'battery'], { config: { perHour: 1 } })
    t.sense(front(TERMINAL))
    t.sense(theme(true))
    expect(t.acts()).toEqual([])
    t.sense(front(FINDER))
    t.idle(0)
    t.sense(theme(true))
    expect(t.acts()).toEqual(['screenDim'])
    t.idle(10)
    t.host.battery(30, false)
    t.host.battery(19, false)
    t.pass(5)
    expect(t.texts()).toHaveLength(1)
    // The one line of this hour is said, and a gesture is still made.
    t.pass(61)
    t.sense(theme(false))
    expect(t.acts()).toEqual(['screenDim', 'screenBright'])
  })

  it('is not made while the screen is locked', () => {
    const t = run(['screen'])
    t.system('lock')
    t.sense(theme(true))
    expect(t.acts()).toEqual([])
  })
})

describe('what the sensors send', () => {
  it('is read field by field, and anything else is dropped', () => {
    expect(parseFact('{"kind":"front","bundle":"com.example.x","category":"public.app-category.games","title":"SENTINEL"}'))
      .toEqual({ kind: 'front', bundle: 'com.example.x', category: 'public.app-category.games' })
    expect(parseFact('{"kind":"meeting","camera":true,"mic":true,"app":true}')).toEqual({ kind: 'meeting', camera: true })
    expect(parseFact('{"kind":"volume","volume":130,"muted":false,"reset":true}')).toEqual({ kind: 'volume', muted: false, reset: true })
    expect(parseFact('{"kind":"theme","dark":true}')).toEqual({ kind: 'theme', dark: true })
    expect(parseFact('{"kind":"SENTINEL"}')).toBeUndefined()
    expect(parseFact('not json')).toBeUndefined()
    expect(parseFact('null')).toBeUndefined()
  })
})

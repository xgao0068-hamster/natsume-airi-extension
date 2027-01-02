/**
 * The menu bar, the clock, the four keys, WeChat in front, headphones and screens, and the head taps.
 * The cases of the Lua specs that they replace are listed in `docs/hammerspoon-move-menu.md` of the tag
 * `hammerspoon-last`.
 */
import type { DeskMenu } from '../shared/desk-menu'

import { describe, expect, it } from 'vitest'

import { Japanese } from '../voice/ja'
import { KEY_SECONDS, parseKeyLine } from './observers/keys'
import { parsePick } from './observers/menu'
import { HEADPHONES_LINE, parseOutput, PROBE_DELAY_SECONDS, SCREEN_ADDED_LINE, SCREEN_GONE_LINE } from './observers/output'
import { daysTogether, HER_DAY, TOUCH_LINES, touchPick } from './observers/touch'
import { WECHAT } from './observers/wechat'
import { at, rig } from './test-support'

const MENU: DeskMenu = {
  shown: true,
  items: [{ id: 'hide', name: '藏起来', checked: false }, { sep: true }, { id: 'wake:off', name: '一直在听', checked: true }],
  tip: '夏目',
  icon: true,
}

/** The answer of the probe comes in a later turn. */
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0))

describe('the clock in the menu bar', () => {
  it('starts its helper only when Hammerspoon can have heard that its own clock moved', () => {
    const r = rig({ items: ['clock'] })
    expect(r.helpers).toHaveLength(0)
    r.main({ held: true })
    expect(r.helpers).toHaveLength(0)
    r.main()
    r.main()
    expect(r.helpers.map(helper => helper.kind)).toEqual(['clock'])
  })
})

describe('the menu in the menu bar', () => {
  it('is drawn only with a menu of Hammerspoon, and sent again only when it changed', () => {
    const r = rig({ items: ['menu'] })
    r.main()
    r.menu(MENU)
    expect(r.helpers).toHaveLength(0)
    r.hs()
    const { shown: _shown, ...drawn } = MENU
    expect(r.helper('menu')!.sent.map(line => JSON.parse(line) as unknown)).toEqual([drawn])
    r.menu(MENU)
    expect(r.helper('menu')!.sent).toHaveLength(1)
    r.menu({ ...MENU, tip: '夏目 · 专注中' })
    expect(r.helper('menu')!.sent).toHaveLength(2)
    r.menu({ ...MENU, shown: false })
    expect(r.helper('menu')).toBeUndefined()
  })

  it('reports a pick only of an item that is in the menu, and goes when Hammerspoon goes', () => {
    const r = rig({ items: ['menu'] })
    r.main()
    r.hs()
    r.menu(MENU)
    r.helper('menu')!.line('{"pick":"wake:off"}')
    r.helper('menu')!.line('{"pick":"quit"}')
    r.helper('menu')!.line('not json')
    expect(r.picks()).toEqual(['wake:off'])
    r.gone()
    expect(r.helper('menu')).toBeUndefined()
  })

  it('reads the pick of the helper', () => {
    expect(parsePick('{"pick":"hide"}')).toBe('hide')
    expect(parsePick('{"pick":3}')).toBeUndefined()
    expect(parsePick('null')).toBeUndefined()
  })
})

describe('the four key combinations', () => {
  const press = (r: ReturnType<typeof rig>, key: string): void => {
    r.helper('keys')!.line(JSON.stringify({ key }))
    r.time.advance(KEY_SECONDS)
  }

  it('do not count as taken until the helper says that it may listen', () => {
    const r = rig({ items: ['unlock', 'keys'] })
    expect(r.running()).toEqual(['unlock'])
    r.helper('keys')!.line('{"permission":false}')
    expect(r.running()).toEqual(['unlock'])
    expect(r.of('desk.log')).toContainEqual(expect.objectContaining({ event: 'keys', why: 'no-permission' }))
    r.helper('keys')!.line('{"permission":true}')
    expect(r.running()).toEqual(['unlock', 'keys'])
  })

  it('give a gesture for each of the four, once a minute for each', () => {
    const r = rig({ items: ['keys'] })
    r.main()
    r.hs()
    r.helper('keys')!.line('{"key":"s"}')
    expect(r.acts()).toEqual([])
    r.time.advance(KEY_SECONDS)
    press(r, 's')
    press(r, 'z')
    press(r, 'v')
    press(r, 'c')
    press(r, 'copied')
    expect(r.acts()).toEqual(['saved', 'undoLeft', 'pasted', 'copied'])
    r.time.advance(60)
    press(r, 's')
    expect(r.acts().at(-1)).toBe('saved')
    expect(r.acts()).toHaveLength(5)
  })

  it('make copy, paste, and save over a window in full screen too, and not undo', () => {
    const r = rig({ items: ['keys'] })
    r.main({ fullscreen: true })
    r.hs()
    press(r, 'z')
    press(r, 's')
    press(r, 'v')
    press(r, 'copied')
    expect(r.acts()).toEqual(['saved', 'pasted', 'copied'])
  })

  it('make no copy gesture for a ⌘C that was pressed with the launcher open', () => {
    const r = rig({ items: ['keys'] })
    r.main()
    r.hs({ busy: true })
    press(r, 'c')
    r.hs()
    press(r, 'copied')
    expect(r.acts()).toEqual([])
    press(r, 'c')
    press(r, 'copied')
    expect(r.acts()).toEqual(['copied'])
  })

  it('are not listened to when switched off, and Hammerspoon does not listen either', () => {
    const r = rig({ items: ['keys'], config: { keys: false } })
    expect(r.helpers).toHaveLength(0)
    expect(r.running()).toEqual(['keys'])
  })

  it('go back to Hammerspoon when the helper cannot be kept running', () => {
    const r = rig({ items: ['keys'] })
    r.helper('keys')!.line('{"permission":true}')
    r.helper('keys')!.gaveUp()
    expect(r.running()).toEqual([])
  })

  it('take from the helper only which of the four it was', () => {
    expect(parseKeyLine('{"key":"z"}')).toEqual({ key: 'z' })
    expect(parseKeyLine('{"permission":false}')).toEqual({ permission: false })
    expect(parseKeyLine('{"key":"a"}')).toBeUndefined()
    expect(parseKeyLine('{"text":"typed"}')).toBeUndefined()
    expect(parseKeyLine('')).toBeUndefined()
  })
})

describe('WeChat in front', () => {
  const front = (r: ReturnType<typeof rig>, bundle: string): void => r.sense({ kind: 'front', bundle })

  it('quiets her, until another application is in front', () => {
    const r = rig({ items: ['wechat'] })
    r.main()
    r.hs()
    front(r, WECHAT)
    expect(r.state().wechat).toBe(true)
    front(r, 'com.example.editor')
    expect(r.state().wechat).toBe(false)
  })

  it('takes the microphone for a call only when it is not her own recording', () => {
    const r = rig({ items: ['wechat'], config: { wechatQuiet: false } })
    r.main()
    r.hs()
    front(r, WECHAT)
    expect(r.state().wechat).toBe(false)
    r.sense({ kind: 'meeting', camera: false, mic: true, app: false })
    expect(r.state().wechat).toBe(true)
    r.hs({ micSelf: true })
    expect(r.state().wechat).toBe(false)
  })

  it('does nothing with the switch for WeChat off', () => {
    const r = rig({ items: ['wechat'], config: { wechat: false } })
    r.main()
    r.hs()
    front(r, WECHAT)
    expect(r.state().wechat).toBe(false)
  })
})

describe('headphones and external screens', () => {
  async function probe(r: ReturnType<typeof rig>, answer: string | undefined): Promise<void> {
    r.output.answer = answer
    r.sense({ kind: 'volume', reset: true })
    r.time.advance(PROBE_DELAY_SECONDS)
    await settle()
  }

  it('reads the answer of the probe', () => {
    expect(parseOutput('out bluetooth 0\n')).toBe(true)
    expect(parseOutput('out usb 1')).toBe(true)
    expect(parseOutput('out builtin 0')).toBe(false)
    expect(parseOutput('out none 0')).toBe(false)
    expect(parseOutput('')).toBeUndefined()
    expect(parseOutput(undefined)).toBeUndefined()
  })

  it('says it when headphones come, not for those that were there at the start', async () => {
    const r = rig({ items: ['output'], config: { devices: true } })
    r.main()
    r.hs()
    await probe(r, 'out bluetooth 0')
    expect(r.texts()).toEqual([])
    r.time.advance(600)
    await probe(r, 'out builtin 0')
    // A probe that fails is not read as "no headphones" or as headphones.
    await probe(r, undefined)
    expect(r.texts()).toEqual([])
    await probe(r, 'out bluetooth 0')
    expect(r.texts()).toEqual([HEADPHONES_LINE])
  })

  it('says it when a screen comes or goes', () => {
    const r = rig({ items: ['output'], config: { devices: true } })
    r.main()
    r.hs()
    r.screens(1)
    r.time.advance(600)
    r.screens(1, 2)
    r.time.advance(600)
    r.screens(1)
    r.time.advance(600)
    r.screens(1)
    expect(r.texts()).toEqual([SCREEN_ADDED_LINE, SCREEN_GONE_LINE])
  })

  it('says nothing with the switch off, which is the default', async () => {
    const r = rig({ items: ['output'] })
    r.main()
    r.hs()
    await probe(r, 'out builtin 0')
    await probe(r, 'out bluetooth 0')
    r.screens(1)
    r.screens(1, 2)
    expect(r.texts()).toEqual([])
  })
})

describe('a tap on her head', () => {
  const base = { taps: 1, hour: 15, bedtime: false, mealNag: false, sitNag: false, roll: 4, pick: 2 }

  it('picks by the row of taps, the night, what she just told you, the morning, and chance', () => {
    expect(touchPick({ ...base, taps: 3 })).toBe('……你很闲？')
    expect(touchPick({ ...base, taps: 5 })).toBe('……再摸收费。')
    expect(touchPick({ ...base, taps: 8 })).toBe('……再摸收费。')
    expect(touchPick({ ...base, hour: 1, bedtime: true })).toBe('……还不睡？')
    expect(touchPick({ ...base, sitNag: true })).toBe('……站起来了没？')
    expect(touchPick({ ...base, hour: 13, mealNag: true, sitNag: true })).toBe('……吃了没？')
    expect(touchPick({ ...base, hour: 7 })).toBe('……刚起，别闹。')
    expect(touchPick({ ...base, roll: 1, pick: 1 })).toBe(HER_DAY[0])
    expect(touchPick(base)).toBe(TOUCH_LINES[1])
    expect(touchPick({ ...base, roll: 2, days: 30 })).toBe('……笨蛋。')
    expect(touchPick({ ...base, roll: 2, days: 10 })).toBe(TOUCH_LINES[1])
  })

  it('counts the days from the first one', () => {
    expect(daysTogether('2026-11-02', '2026-11-02')).toBe(1)
    expect(daysTogether('2026-10-04', '2026-11-02')).toBe(30)
    expect(daysTogether(undefined, '2026-11-02')).toBeUndefined()
  })

  it('has Japanese for each line', () => {
    const japanese = new Japanese()
    const all = [...TOUCH_LINES, ...HER_DAY, '……再摸收费。', '……你很闲？', '……还不睡？', '……吃了没？', '……站起来了没？', '……刚起，别闹。', '……笨蛋。']
    for (const line of all)
      expect(japanese.say(line), line).toBeDefined()
  })

  it('answers at once and out loud, and counts the taps of one row', () => {
    const r = rig({ items: ['touch'] })
    r.main()
    r.hs()
    r.host.handle({ v: 1, type: 'desk.event', name: 'head-tap' })
    expect(r.said()).toMatchObject([{ kind: 'touch', voiced: true }])
    r.time.advance(1)
    r.host.handle({ v: 1, type: 'desk.event', name: 'head-tap' })
    r.time.advance(1)
    r.host.handle({ v: 1, type: 'desk.event', name: 'head-tap' })
    expect(r.texts().at(-1)).toBe('……你很闲？')
    r.time.advance(60)
    r.host.handle({ v: 1, type: 'desk.event', name: 'head-tap' })
    expect(r.texts().at(-1)).not.toBe('……你很闲？')
  })

  it('asks why you are still up only one time a night', () => {
    const r = rig({ items: ['touch'], now: at(1, 0, 3), config: { bedtime: '00:30' } })
    r.main()
    r.hs()
    r.host.handle({ v: 1, type: 'desk.event', name: 'head-tap' })
    r.time.advance(60)
    r.host.handle({ v: 1, type: 'desk.event', name: 'head-tap' })
    expect(r.texts()[0]).toBe('……还不睡？')
    expect(r.texts()[1]).not.toBe('……还不睡？')
    expect(r.stored.state.touchBed).toBe('2026-11-02')
  })
})

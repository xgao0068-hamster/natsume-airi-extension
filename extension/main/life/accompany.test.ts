import type { AccompanyHost, GrooveState } from './accompany'
import type { Performance } from '../triggers'

import { describe, expect, it } from 'vitest'

import { ACTION_MS } from '../../shared/performances'
import { FakeClock } from '../test-support'
import { Accompany, AGAIN_LINE, CARE_LINE, COMEBACK_LINES, FAIL_LINE, GROOVE_AT_MS, PASS_LINES, QUIET_MAX_MS, QUIET_MIN_MS } from './accompany'

const BEAT = { in: 120, period: 500, accent: 0.1, size: 1.1 }

function world() {
  const clock = new FakeClock()
  const state = { still: false, osuStill: false, sitting: false }
  const grooves: GrooveState[] = []
  const performed: Array<Performance & { inGame: boolean, at: number }> = []
  const bubbles: string[] = []
  const facings: number[] = []
  const playing: boolean[] = []
  const calls: string[] = []
  const listens: boolean[] = []
  const kept: Parameters<AccompanyHost['keepBeat']>[0][] = []
  let seed = 0
  const host: AccompanyHost = {
    clock,
    guard: (_name, callback) => callback,
    // Spread over the whole range, and the same at every run.
    random: () => (seed = (seed + 0.37) % 1),
    still: () => state.still,
    osuStill: () => state.osuStill,
    sitting: () => state.sitting,
    inward: () => -1,
    groove: groove => grooves.push(groove),
    listenBeats: on => listens.push(on),
    keepBeat: beat => kept.push(beat),
    playing: on => playing.push(on),
    facing: degrees => facings.push(degrees),
    perform: (performance, inGame) => performed.push({ ...performance, inGame, at: clock.now() }),
    glance: () => calls.push('glance'),
    bubble: text => bubbles.push(text),
    hideBubble: () => calls.push('hideBubble'),
    goHome: () => calls.push('goHome'),
  }
  const accompany = new Accompany(host)
  return {
    accompany,
    clock,
    state,
    grooves,
    performed,
    bubbles,
    facings,
    playing,
    calls,
    listens,
    kept,
    groove: () => grooves.at(-1),
    actions: () => performed.flatMap(performance => performance.action ?? []),
    /** A song starts, and its beat is heard. */
    song: () => {
      accompany.song('start')
      accompany.beat(BEAT)
    },
    osu: (screen: 'none' | 'select' | 'play' | 'results', cue?: Parameters<Accompany['game']>[0]['cue'], more: { move?: boolean, long?: boolean } = {}) =>
      accompany.game({ screen, move: more.move ?? true, ...(cue ? { cue } : {}), ...(more.long ? { long: true } : {}) }),
  }
}

describe('a song', () => {
  it('begins with a look, then a smile, then moves', () => {
    const t = world()
    t.song()
    expect(t.performed.map(item => item.action)).toEqual(['lookUp'])
    t.clock.advance(1400)
    expect(t.performed.at(-1)).toMatchObject({ face: 'bliss' })
    expect(t.grooves).toEqual([])
    t.clock.advance(GROOVE_AT_MS)
    expect(t.groove()!.move).not.toBe('none')
  })

  it('has no move and no pace of its own while no beat is heard, and listens quietly (PRO-1346)', () => {
    const t = world()
    t.accompany.song('start')
    t.clock.advance(5000)
    expect(t.grooves).toEqual([])
    const before = t.performed.length
    t.clock.advance(300_000)
    expect(t.grooves).toEqual([])
    const after = t.performed.slice(before)
    const tilts = after.filter(item => item.action !== undefined)
    // A tilt of her head to one side and then to the other, and nothing with a beat of its own.
    expect(new Set(tilts.map(item => item.action))).toEqual(new Set(['tiltLeft', 'tiltRight']))
    for (let i = 1; i < tilts.length; i++) {
      expect(tilts[i]!.action).not.toBe(tilts[i - 1]!.action)
      expect(tilts[i]!.at - tilts[i - 1]!.at).toBeGreaterThanOrEqual(QUIET_MIN_MS)
    }
    // Not at even times.
    expect(new Set(tilts.slice(1).map((item, i) => item.at - tilts[i]!.at)).size).toBeGreaterThan(3)
    expect(QUIET_MAX_MS).toBeGreaterThan(QUIET_MIN_MS)
  })

  it('takes up a move when the beat comes, and ends it when the beat is lost', () => {
    const t = world()
    t.accompany.song('start')
    t.clock.advance(10_000)
    expect(t.grooves).toEqual([])
    t.accompany.beat(BEAT)
    expect(t.groove()!.move).not.toBe('none')
    t.accompany.beat(undefined)
    expect(t.groove()).toMatchObject({ move: 'none' })
  })

  it('changes the way she moves, with a rest between, and never the same twice in a row', () => {
    const t = world()
    t.song()
    t.clock.advance(120_000)
    const moves = t.grooves.map(groove => groove.move).filter((move, index, all) => move !== all[index - 1])
    const shown = moves.filter(move => move !== 'none')
    expect(shown.length).toBeGreaterThan(5)
    expect(new Set(shown).size).toBeGreaterThan(2)
    for (let i = 1; i < shown.length; i += 1)
      expect(shown[i]).not.toBe(shown[i - 1])
    expect(moves.filter(move => move === 'none').length).toBeGreaterThan(5)
  })

  it('does a larger thing every few minutes, and grows more relaxed with one song', () => {
    const t = world()
    t.song()
    t.clock.advance(170_000)
    const large = () => t.performed.filter(item => item.action === 'spin' || item.mark === 'note' || item.holdMs === 6000)
    expect(large()).toHaveLength(0)
    t.clock.advance(1_200_000)
    expect(large().length).toBeGreaterThanOrEqual(3)
    expect(Math.max(...t.grooves.map(groove => groove.relax))).toBe(1)
    expect(t.grooves.find(groove => groove.move !== 'none')!.relax).toBe(0)
  })

  it('turns on a strong beat, and does nothing with a pace of its own (PRO-1346)', () => {
    const t = world()
    t.song()
    t.clock.advance(3_600_000)
    const spins = t.performed.filter(item => item.action === 'spin')
    expect(spins.length).toBeGreaterThan(0)
    // The beat was told once, at 0: a strong one comes at 120 ms and every 1000 ms after it.
    for (const spin of spins)
      expect((spin.at - BEAT.in) % (BEAT.period * 2)).toBe(0)
    expect(t.actions()).not.toContain('stepDance')
    expect(t.actions()).not.toContain('sway')
  })

  it('stays on her seat while she sits', () => {
    const t = world()
    t.state.sitting = true
    t.song()
    t.clock.advance(1_200_000)
    expect(t.grooves.map(groove => groove.move)).not.toContain('tap')
    expect(t.grooves.map(groove => groove.move)).toContain('seat')
    expect(t.actions()).not.toContain('spin')
    expect(t.actions()).not.toContain('stepDance')
  })

  it('stops at a pause, looks, and comes back to her usual face', () => {
    const t = world()
    t.song()
    t.clock.advance(10_000)
    t.accompany.song('pause')
    expect(t.groove()).toMatchObject({ move: 'none' })
    expect(t.calls).toContain('glance')
    const before = t.performed.length
    t.clock.advance(60_000)
    expect(t.performed.slice(before).map(item => item.face)).toEqual(['relieved'])
  })

  it('does nothing while something forbids it, and goes on after it', () => {
    const t = world()
    t.song()
    t.clock.advance(10_000)
    t.state.still = true
    t.accompany.refresh()
    expect(t.groove()).toMatchObject({ move: 'none' })
    expect(t.accompany.listening).toBe(false)
    const before = t.performed.length
    t.clock.advance(600_000)
    expect(t.performed).toHaveLength(before)
    t.state.still = false
    t.clock.advance(1000)
    t.accompany.beat(BEAT)
    expect(t.groove()!.move).not.toBe('none')
  })

  it('moves also when what forbade it was there at the start', () => {
    const t = world()
    t.state.still = true
    t.accompany.song('start')
    t.accompany.refresh()
    t.clock.advance(5000)
    expect(t.performed).toEqual([])
    t.state.still = false
    t.clock.advance(1000)
    t.accompany.beat(BEAT)
    expect(t.groove()!.move).not.toBe('none')
  })

  it('tells a new page what runs, once the beat is said again', () => {
    const t = world()
    t.song()
    t.clock.advance(5000)
    const count = t.grooves.length
    t.accompany.reset()
    t.accompany.beat(BEAT)
    expect(t.grooves).toHaveLength(count + 1)
  })
})

describe('a new track', () => {
  /** A song with a beat plays, and the clock is at `at`. Only what comes after counts. */
  function playingAt(at = 16_520) {
    const t = world()
    t.song()
    t.clock.advance(at)
    t.performed.length = 0
    const tilts = () => t.performed.filter(item => item.action === 'tiltLeft').map(item => item.at)
    /** As the watch process tells it: the old beat goes, and then the change. */
    const change = () => {
      t.accompany.beat(undefined)
      t.accompany.song('change')
    }
    return { ...t, tilts, change }
  }

  it('lets the tilt end when the same switch is told twice (PRO-1581)', () => {
    const t = playingAt()
    t.change()
    t.clock.advance(400)
    t.accompany.beat(BEAT)
    expect(t.groove()!.move).not.toBe('none')
    const pending = t.clock.pending
    t.change()
    // The second change is a real one: the beat goes, and she smiles.
    expect(t.kept.at(-1)).toBeUndefined()
    expect(t.groove()!.move).toBe('none')
    // Without an intensity: not the soft face that is renewed on its own.
    expect(t.performed.filter(item => item.face === 'smile' && item.intensity === undefined).map(item => item.at)).toEqual([16_520, 16_920])
    expect(t.clock.pending).toBe(pending)
    t.clock.advance(5000)
    expect(t.tilts()).toEqual([16_520])
    t.accompany.beat(BEAT)
    expect(t.groove()!.move).not.toBe('none')
  })

  it.each([
    [ACTION_MS.tiltLeft - 1, 1],
    [ACTION_MS.tiltLeft, 2],
  ])('after %i ms has %i tilt(s)', (gap, count) => {
    const t = playingAt()
    t.change()
    t.clock.advance(gap)
    t.change()
    expect(t.tilts()).toHaveLength(count)
  })

  it('does not wait longer for each change that had no tilt', () => {
    const t = playingAt()
    for (let i = 0; i < 6; i++) {
      t.change()
      t.clock.advance(400)
    }
    // The first at or past one tilt from the first, and nothing late after it.
    t.clock.advance(5000)
    expect(t.tilts()).toEqual([16_520, 18_120])
  })

  it('counts no tilt that was not asked for while she was still', () => {
    const t = playingAt()
    t.state.still = true
    t.change()
    t.state.still = false
    t.clock.advance(400)
    t.change()
    expect(t.tilts()).toEqual([16_920])
  })

  it.each<[string, (t: ReturnType<typeof playingAt>) => void]>([
    ['a pause and a resume', (t) => {
      t.accompany.song('pause')
      t.accompany.song('resume')
    }],
    ['a stop and a start', (t) => {
      t.accompany.song('stop')
      t.accompany.song('start')
    }],
    ['a new page of the stage', t => t.accompany.reset()],
    ['a quiet moment', (t) => {
      t.state.still = true
      t.accompany.refresh()
      t.state.still = false
      t.accompany.refresh()
    }],
    ['a clock that went back', t => t.clock.block(-1000)],
  ])('tilts again after %s', (_, between) => {
    const t = playingAt()
    t.change()
    t.clock.advance(100)
    between(t)
    t.clock.advance(100)
    t.change()
    expect(t.tilts()).toHaveLength(2)
  })
})

describe('a play of osu!', () => {
  it('nods a little toward the screen, with no bubble, no voice, and no other move', () => {
    const t = world()
    t.osu('select')
    t.osu('play')
    t.clock.advance(120_000)
    expect(t.groove()).toMatchObject({ move: 'nod', level: 0.3 })
    expect(t.grooves).toHaveLength(1)
    expect(t.facings).toEqual([-45])
    expect(t.playing).toEqual([true])
    expect(t.calls).toEqual(['hideBubble', 'goHome'])
    expect(t.bubbles).toEqual([])
    expect(t.performed).toEqual([])
    t.osu('results', 'pass')
    expect(t.groove()).toMatchObject({ move: 'none' })
    expect(t.facings).toEqual([-45, 0])
    expect(t.playing).toEqual([true, false])
  })

  it('does not move at all during a play when the setting says so, and still draws less', () => {
    const t = world()
    t.osu('play', undefined, { move: false })
    expect(t.grooves).toEqual([])
    expect(t.facings).toEqual([])
    expect(t.calls).toEqual([])
    expect(t.playing).toEqual([true])
  })

  it('adds nothing during a quick retry, and says the caring line after it', () => {
    const t = world()
    t.osu('play')
    t.osu('play', 'failCare')
    t.clock.advance(10_000)
    expect(t.bubbles).toEqual([])
    expect(t.performed).toEqual([])
    t.osu('select')
    expect(t.bubbles).toEqual([CARE_LINE])
  })

  it('is glad at a pass, another way each time, and longer after a long map', () => {
    const t = world()
    t.osu('results', 'pass')
    t.osu('select')
    t.osu('results', 'pass', { long: true })
    t.clock.advance(5000)
    expect(t.actions()).toHaveLength(3)
    expect(t.actions()[0]).not.toBe(t.actions()[1])
    expect(t.actions()[2]).toBe('hopTwice')
    expect(t.performed.every(item => item.inGame)).toBe(true)
    expect(t.bubbles).toHaveLength(2)
    expect(t.bubbles.every(text => (PASS_LINES as readonly string[]).includes(text))).toBe(true)
  })

  it('says ah and cheers you on after a fail, then only keeps you company, and is gladdest at the pass', () => {
    const t = world()
    t.osu('select', 'fail')
    t.clock.advance(2000)
    expect(t.bubbles).toEqual([FAIL_LINE, AGAIN_LINE])
    t.osu('play')
    t.osu('select', 'failQuiet')
    t.clock.advance(5000)
    expect(t.bubbles).toHaveLength(2)
    expect(t.performed.at(-1)).toMatchObject({ face: 'relieved' })
    t.osu('play')
    const before = t.performed.length
    t.osu('results', 'comeback')
    t.clock.advance(10_000)
    expect(t.performed.slice(before).map(item => item.action)).toEqual(['spin', 'cheer', 'starryEyes'])
    expect((COMEBACK_LINES as readonly string[]).includes(t.bubbles.at(-1)!)).toBe(true)
  })

  it('ends what was to come when the next play begins', () => {
    const t = world()
    t.osu('select', 'fail')
    t.osu('play')
    const count = t.performed.length
    t.clock.advance(5000)
    expect(t.performed).toHaveLength(count)
    expect(t.bubbles).toEqual([FAIL_LINE])
  })

  it('does nothing while something besides the game forbids it', () => {
    const t = world()
    t.osu('play')
    t.state.osuStill = true
    t.accompany.refresh()
    expect(t.groove()).toMatchObject({ move: 'none' })
    expect(t.facings.at(-1)).toBe(0)
    t.osu('results', 'pass')
    expect(t.performed).toEqual([])
    expect(t.bubbles).toEqual([])
    expect(t.accompany.company).toBe(false)
  })

  it('leaves the song alone while osu! is in front, and takes it up again', () => {
    const t = world()
    t.song()
    t.clock.advance(5000)
    t.osu('select')
    expect(t.groove()).toMatchObject({ move: 'none' })
    const count = t.performed.length
    t.clock.advance(600_000)
    expect(t.performed).toHaveLength(count)
    t.osu('none')
    t.clock.advance(1000)
    expect(t.groove()!.move).not.toBe('none')
  })
})

describe('the beat', () => {
  it('is asked for while a song plays, and no more when it pauses or she may not move', () => {
    const t = world()
    expect(t.listens).toEqual([])
    t.accompany.song('start')
    expect(t.listens).toEqual([true])
    t.accompany.beat(BEAT)
    expect(t.kept).toEqual([BEAT])
    t.accompany.song('pause')
    expect(t.listens).toEqual([true, false])
    expect(t.kept).toEqual([BEAT, undefined])
    // A late one is dropped.
    t.accompany.beat(BEAT)
    expect(t.kept).toEqual([BEAT, undefined])
    t.accompany.song('resume')
    t.state.still = true
    t.accompany.refresh()
    expect(t.listens).toEqual([true, false, true, false])
  })

  it('is asked for while osu! is in front, unless the setting keeps her still', () => {
    const t = world()
    t.osu('select')
    t.osu('play')
    t.osu('results', 'pass')
    expect(t.listens).toEqual([true])
    t.osu('none')
    expect(t.listens).toEqual([true, false])
    t.osu('play', undefined, { move: false })
    expect(t.listens).toEqual([true, false])
  })

  it('can be switched off and on, to compare what it costs', () => {
    const t = world()
    t.osu('play')
    t.accompany.demo('beats.off')
    t.accompany.demo('beats.on')
    expect(t.listens).toEqual([true, false, true])
  })
})

describe('moving with the energy of the song', () => {
  const chorus = (item: Performance) => item.action === 'hopTwice' || item.action === 'cheer' || item.action === 'stepDance'

  function start(sitting = false) {
    const t = world()
    t.state.sitting = sitting
    t.accompany.song('start')
    t.accompany.beat({ ...BEAT, energy: 'quiet' })
    t.clock.advance(3000)
    return t
  }

  it('changes on the strong beat and spaces highlights at least 45 seconds apart, including timed ones', () => {
    const t = start()
    const highlights = () => t.performed.filter(item => item.action === 'spin' || chorus(item) || item.mark === 'note' || item.holdMs === 6000)
    expect(t.groove()).toMatchObject({ move: 'sway', level: 1, energy: 'quiet' })
    t.accompany.beat({ ...BEAT, energy: 'lively' })
    t.clock.advance(119)
    expect(t.groove()).toMatchObject({ move: 'sway', level: 1, energy: 'quiet' })
    expect(highlights()).toHaveLength(0)
    t.clock.advance(1)
    expect(t.groove()!.energy).toBe('lively')
    expect(highlights().map(item => item.at)).toEqual([3120])
    t.accompany.demo('music.big')
    for (const at of [13_000, 23_000, 33_000, 48_000]) {
      t.clock.advance(at - t.clock.now())
      t.accompany.beat({ ...BEAT, energy: at === 13_000 || at === 33_000 ? 'normal' : 'lively' })
      t.clock.advance(120)
    }
    expect(highlights().map(item => item.at)).toEqual([3120, 48_120])
  })

  it('chooses a different front-facing action for each consecutive chorus', () => {
    const t = start()
    for (let i = 0; i < 5; i++) {
      t.accompany.beat({ ...BEAT, energy: 'lively' })
      t.clock.advance(20_000)
      t.accompany.beat({ ...BEAT, energy: 'normal' })
      t.clock.advance(25_000)
    }
    const actions = t.performed.filter(chorus).map(item => item.action)
    expect(actions).toHaveLength(5)
    for (let i = 1; i < actions.length; i++)
      expect(actions[i]).not.toBe(actions[i - 1])
    expect(t.actions()).not.toContain('spin')
  })

  it('keeps the fallback segment when the first estimate is normal', () => {
    const t = start()
    t.accompany.beat(undefined)
    t.accompany.beat(BEAT)
    const count = t.grooves.length
    t.clock.advance(1000)
    t.accompany.beat({ ...BEAT, energy: 'normal' })
    t.clock.advance(1000)
    expect(t.grooves).toHaveLength(count)
    expect(t.actions()).toEqual(['lookUp'])
  })

  it('uses a fallback move on relock without treating the first tier as a chorus', () => {
    const t = start()
    t.accompany.beat(undefined)
    t.accompany.beat(BEAT)
    const count = t.grooves.length
    t.clock.advance(1000)
    t.accompany.beat({ ...BEAT, energy: 'lively' })
    t.clock.advance(119)
    expect(t.grooves).toHaveLength(count)
    t.clock.advance(1)
    expect(t.groove()?.energy).toBe('lively')
    expect(t.performed.filter(chorus)).toHaveLength(0)
    expect(t.actions()).toEqual(['lookUp'])
    t.clock.advance(30_000)
    const rests = t.grooves.slice(count).filter(item => item.move === 'none')
    expect(rests.length).toBeGreaterThan(1)
    expect(rests.every(item => item.energy === 'lively')).toBe(true)
  })

  it('does not postpone a chorus when the sound output is several reports behind', () => {
    const t = start()
    for (let i = 0; i < 3; i++) {
      t.accompany.beat({ ...BEAT, in: 2120, energy: 'lively' })
      t.clock.advance(1000)
    }
    expect(t.performed.filter(chorus).map(item => item.at)).toEqual([5120])
  })

  it('uses small steps, rests for eight beats after 90 seconds and resumes without a new highlight', () => {
    const t = start()
    t.accompany.beat({ ...BEAT, energy: 'lively' })
    t.clock.advance(90_500)
    expect(t.grooves.map(item => item.move)).toContain('step')
    expect(t.groove()!.move).toBe('none')
    t.clock.advance(3999)
    expect(t.groove()!.move).toBe('none')
    t.clock.advance(1)
    expect(t.groove()!.move).not.toBe('none')
    expect(t.performed.filter(chorus)).toHaveLength(1)
  })

  it('stays seated across all three levels and uses a musical note at the chorus', () => {
    const t = start(true)
    expect(t.groove()).toMatchObject({ move: 'seat', level: 1, energy: 'quiet' })
    t.accompany.beat({ ...BEAT, energy: 'normal' })
    t.clock.advance(5000)
    t.accompany.beat({ ...BEAT, energy: 'lively' })
    t.clock.advance(70_000)
    expect(t.performed.filter(item => item.mark === 'note').map(item => item.at)).toEqual([8120])
    expect(t.actions()).toEqual(['lookUp'])
    expect(t.grooves.every(item => !['step', 'tap'].includes(item.move))).toBe(true)
  })

  it('keeps osu! to a small nod and drops pending changes when the beat goes away', () => {
    const t = start()
    t.osu('play')
    expect(t.groove()).toMatchObject({ move: 'nod', level: 0.22 })
    t.accompany.beat({ ...BEAT, energy: 'lively' })
    t.clock.advance(120)
    expect(t.groove()).toMatchObject({ move: 'nod', level: 0.3 })
    expect(t.actions()).toEqual(['lookUp'])
    t.osu('none')
    t.accompany.beat({ ...BEAT, energy: 'normal' })
    t.clock.advance(1000)
    t.accompany.beat({ ...BEAT, energy: 'lively' })
    t.accompany.beat(undefined)
    t.clock.advance(1000)
    expect(t.groove()!.move).toBe('none')
    expect(t.actions()).toEqual(['lookUp'])
  })
})

it('distinguishes waiting, recording and disabled beat tracking', () => {
  const t = world()
  expect(t.accompany.beatMode).toBe('waiting')
  t.accompany.song('start')
  expect(t.accompany.beatMode).toBe('wanted')
  t.state.still = true
  t.accompany.refresh()
  expect(t.accompany.beatMode).toBe('paused')
  t.accompany.demo('beats.off')
  t.state.still = false
  t.accompany.refresh()
  expect(t.accompany.beatMode).toBe('off')
  expect(t.listens).toEqual([true, false])
})

it('stops osu nods even though play protection remains active', () => {
  const t = world()
  t.osu('play')
  t.accompany.demo('beats.off')
  expect(t.groove()?.move).toBe('none')
  expect(t.playing).toEqual([true])
})

it('keeps natural listening and game protection with a saved opt-out', () => {
  const t = world()
  t.accompany.allowBeats(false)
  t.song()
  t.clock.advance(120_000)
  expect(t.actions()).toContain('lookUp')
  expect(t.actions().some(action => action.startsWith('tilt'))).toBe(true)
  t.osu('play')
  t.accompany.demo('beats.on')
  t.accompany.beat(BEAT)
  expect(t.playing).toEqual([true])
  expect(t.grooves).toEqual([])
  expect(t.listens).toEqual([])
  t.accompany.allowBeats(true)
  expect(t.listens).toEqual([true])
  expect(t.groove()?.move).toBe('nod')
})

it('cancels a strong-beat entrance and energy cue across a quick off/on', () => {
  const t = world()
  t.song()
  t.clock.advance(10_000)
  t.accompany.beat({ ...BEAT, energy: 'normal' })
  t.accompany.beat({ ...BEAT, energy: 'lively' })
  t.accompany.demo('music.big')
  const count = t.performed.length
  t.accompany.allowBeats(false)
  t.accompany.demo('beats.on')
  t.accompany.beat(BEAT)
  expect(t.accompany.beatMode).toBe('off')
  t.accompany.allowBeats(true)
  t.accompany.beat(BEAT)
  t.clock.advance(1000)
  expect(t.performed).toHaveLength(count)
})

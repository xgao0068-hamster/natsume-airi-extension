import type { FaceName, SymbolName } from '../../shared/performances'
import type { Rect } from './geometry'
import type { ActiveSymbol, SymbolLayoutInput } from './symbols'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { FACE_NAMES, FACE_SYMBOLS, SYMBOL_NAMES } from '../../shared/performances'
import { createDeform, deformSpecOf, IDENTITY } from './figure-motion'
import { rectsOverlap } from './geometry'
import { createSymbols, followHead, headBox, headViewOf, layoutSymbols } from './symbols'

const stage = join(dirname(fileURLToPath(import.meta.url)), '..')

const WINDOW = { width: 216, height: 312 }
/** The head of the standing art in that window. */
const HEAD = headBox({ x: 43.2, y: 49, width: 129.6, height: 261 }, { x: 108, top: 54, eye: 133, chin: 160 })
/** The face that a mark beside the head must not cover: between the brows and the chin, inside the hair. */
const FACE: Rect = { x: HEAD.x - HEAD.halfWidth * 0.6, y: HEAD.eye - 16, width: HEAD.halfWidth * 1.2, height: HEAD.chin - HEAD.eye + 16 }

const BESIDE = SYMBOL_NAMES.filter(name => !['blush', 'tear', 'sigh', 'gloom', 'dust'].includes(name))

function names(symbols: ReturnType<typeof createSymbols>, nowMs: number): SymbolName[] {
  return symbols.step(nowMs).map(item => item.name)
}

function active(name: SymbolName): ActiveSymbol {
  return { name, startedAt: 0, endsAt: 2200, small: false, ofFace: true }
}

function layout(items: ActiveSymbol[], extra: Partial<SymbolLayoutInput> = {}) {
  return layoutSymbols(items, { nowMs: 1000, head: HEAD, view: 'front', window: WINDOW, follow: point => point, ...extra })
}

function boxOf(mark: { x: number, y: number, size: number }): Rect {
  return { x: mark.x - mark.size / 2, y: mark.y - mark.size / 2, width: mark.size, height: mark.size }
}

describe('the marks of the faces', () => {
  it('has one or two marks for every face, or says why it has none', () => {
    for (const name of FACE_NAMES) {
      const table = FACE_SYMBOLS[name]
      if ('none' in table) {
        expect(table.none.length, name).toBeGreaterThan(5)
        continue
      }
      expect(table.length, name).toBeGreaterThanOrEqual(1)
      expect(table.length, name).toBeLessThanOrEqual(2)
    }
    // Those with drawn features say it with them: a mark would say it a second time.
    expect(FACE_NAMES.filter(name => 'none' in FACE_SYMBOLS[name])).toEqual(['smile', 'blank', 'catPlead', 'tongueOut', 'teary', 'drool'])
  })

  it.each([
    ['smile', []],
    ['catSmile', ['flower']],
    ['sad', ['tear']],
    ['angry', ['vein']],
    ['surprised', ['exclaim']],
    ['startled', ['exclaimDouble', 'crack']],
    ['shy', ['blush']],
    ['sleepy', ['zzz']],
    ['yawn', ['zzz']],
    ['smug', ['sparkle']],
    ['speechless', ['sweatBig']],
    ['disgust', ['gloom']],
    ['aggrieved', ['tear']],
    ['worried', ['sweat']],
    ['awkward', ['sweat']],
    ['puzzled', ['question']],
    ['thinking', ['ellipsis']],
    ['expectant', ['sparkle']],
    ['relieved', ['sigh']],
    ['puffed', ['vein', 'sigh']],
    ['mischief', ['note']],
    ['wink', ['heart']],
    ['bliss', ['note', 'heart']],
    ['dizzy', ['swirl']],
  ] as Array<[FaceName, SymbolName[]]>)('%s shows %j when it appears', (face, expected) => {
    const symbols = createSymbols()
    symbols.face(face, 0, { fresh: true })
    expect(names(symbols, 16)).toEqual(expected)
  })
})

describe('how long and how many', () => {
  it('goes within 2.5 seconds, however long the face stays, and does not come again while it stays', () => {
    const symbols = createSymbols()
    symbols.face('dizzy', 0, { fresh: true, holdMs: 60_000 })
    expect(names(symbols, 1500)).toEqual(['swirl'])
    expect(names(symbols, 2500)).toEqual([])
    symbols.face('dizzy', 3000, { fresh: false, holdMs: 60_000 })
    expect(names(symbols, 3016)).toEqual([])
  })

  it('shows at most two at once', () => {
    const symbols = createSymbols()
    symbols.face('puffed', 0, { fresh: true })
    symbols.action('doze', 10)
    expect(symbols.step(20)).toHaveLength(2)
    symbols.face('bliss', 30, { fresh: true })
    expect(names(symbols, 40)).toEqual(['note', 'heart'])
  })

  it('takes the marks of the face before away when the face changes', () => {
    const symbols = createSymbols()
    symbols.face('angry', 0, { fresh: true })
    symbols.face('catSmile', 1000, { fresh: true })
    expect(names(symbols, 1400)).toEqual(['flower'])
    symbols.face('neutral', 1500, { fresh: false })
    expect(names(symbols, 1800)).toEqual([])
  })

  it('shows one sleep mark for a sleepy face that dozes off', () => {
    const symbols = createSymbols()
    symbols.face('sleepy', 0, { fresh: true })
    symbols.action('doze', 0)
    expect(names(symbols, 16)).toEqual(['zzz'])
  })

  it('keeps the idle time quiet, apart from a small sleep mark', () => {
    const symbols = createSymbols()
    for (const face of ['smile', 'pout', 'relieved', 'blank'] as const) {
      symbols.face(face, 0, { fresh: true, idle: true })
      expect(names(symbols, 16), face).toEqual([])
    }
    symbols.face('sleepy', 100, { fresh: true, idle: true })
    expect(symbols.step(116)).toMatchObject([{ name: 'zzz', small: true }])
  })

  it('draws none for a face that asks for none, and drops all of them when the performance stops', () => {
    const symbols = createSymbols()
    symbols.face('pout', 0, { fresh: true, symbols: false })
    expect(names(symbols, 16)).toEqual([])
    symbols.face('angry', 100, { fresh: true })
    symbols.clear()
    expect(names(symbols, 116)).toEqual([])
  })
})

describe('the idea after a time of thought', () => {
  it('lights a bulb when she begins to speak', () => {
    const symbols = createSymbols()
    symbols.face('thinking', 0, { fresh: true, holdMs: 20_000 })
    symbols.speech(5000)
    expect(names(symbols, 5016)).toEqual(['bulb'])
    symbols.speech(9000)
    expect(names(symbols, 9016)).toEqual([])
  })

  it('lights a bulb beside the face of the answer', () => {
    const symbols = createSymbols()
    symbols.face('thinking', 0, { fresh: true })
    symbols.face('catSmile', 1000, { fresh: true })
    expect(names(symbols, 1400)).toEqual(['bulb', 'flower'])
  })

  it('does not light one without a time of thought, or after the thought ended', () => {
    const symbols = createSymbols()
    symbols.speech(0)
    expect(names(symbols, 16)).toEqual([])
    symbols.face('thinking', 100, { fresh: true })
    symbols.face('neutral', 200, { fresh: false })
    symbols.speech(3000)
    expect(names(symbols, 3016)).toEqual([])
  })
})

describe('the marks of a flight (PRO-1235)', () => {
  it('come with no face, go sooner than the others, and are two at most', () => {
    const symbols = createSymbols()
    symbols.mark('stars', 0)
    expect(names(symbols, 16)).toEqual(['stars'])
    expect(names(symbols, 1200)).toEqual([])
    symbols.mark('sweat', 2000)
    symbols.mark('speedLines', 2000)
    symbols.mark('dust', 2000)
    expect(names(symbols, 2016)).toHaveLength(2)
  })

  it('puts the dust at the ground on both sides of her shoes, and leaves it there while her head moves', () => {
    const feet = { x: 108, y: 310 }
    const puffs = layout([active('dust')], { feet, follow: point => ({ x: point.x + 40, y: point.y - 60 }) })
    expect(puffs).toHaveLength(2)
    expect(puffs[0]!.x).toBeLessThan(feet.x)
    expect(puffs[1]!.x).toBeGreaterThan(feet.x)
    for (const puff of puffs)
      expect(puff.y).toBeGreaterThan(280)
  })
})

describe('the place of a mark', () => {
  it.each(BESIDE)('%s is beside or over the head, off the face, and inside the window', (name) => {
    for (const bubble of [undefined, { x: 118, y: 8, width: 90, height: 70 }, { x: 8, y: 8, width: 90, height: 70 }]) {
      const [mark] = layout([active(name)], { bubble })
      expect(rectsOverlap(boxOf(mark!), FACE)).toBe(false)
      if (bubble)
        expect(rectsOverlap(boxOf(mark!), bubble)).toBe(false)
    }
  })

  it.each(SYMBOL_NAMES)('%s stays inside the window of every size, while she leans out', (name) => {
    for (const scale of [1, 4 / 3, 5 / 3]) {
      const window = { width: WINDOW.width * scale, height: WINDOW.height * scale }
      for (const [dx, dy] of [[0, 0], [90, -90], [-90, 90]] as const) {
        for (const mark of layout([active(name)], { window, follow: point => ({ x: point.x * scale + dx, y: point.y * scale + dy }) })) {
          const box = boxOf(mark)
          expect(box.x).toBeGreaterThanOrEqual(-1e-6)
          expect(box.y).toBeGreaterThanOrEqual(-1e-6)
          expect(box.x + box.width).toBeLessThanOrEqual(window.width + 1e-6)
          expect(box.y + box.height).toBeLessThanOrEqual(window.height + 1e-6)
        }
      }
    }
  })

  it('likes the left and the top while the bubble is on the right', () => {
    const [free] = layout([active('vein')])
    expect(free!.x).toBeGreaterThan(HEAD.x)
    const [kept] = layout([active('vein')], { bubble: { x: 180, y: 200, width: 30, height: 40 } })
    expect(kept!.x).toBeLessThan(HEAD.x)
  })

  it('puts two marks in two places, and leaves the second where it is when the first goes', () => {
    const items = [active('vein'), active('question')]
    const [first, second] = layout(items)
    expect(rectsOverlap(boxOf(first!), boxOf(second!))).toBe(false)
    const [alone] = layout([items[1]!])
    expect({ x: alone!.x, y: alone!.y }).toEqual({ x: second!.x, y: second!.y })
  })

  it('blushes on both cheeks from the front, on one from a side, and on none from behind', () => {
    expect(layout([active('blush')])).toHaveLength(2)
    expect(layout([active('blush')], { view: 'left' })).toHaveLength(1)
    expect(layout([active('blush')], { view: 'back' })).toHaveLength(0)
    expect([0, -45, 90, 180].map(headViewOf)).toEqual(['front', 'left', 'right', 'back'])
  })

  it('moves with her head', () => {
    const pivot = { x: 108, y: 310 }
    const point = { x: 108, y: 60 }
    const rest = followHead(HEAD, {}, IDENTITY, pivot)(point)
    expect(rest).toEqual(point)
    expect(followHead(HEAD, { headZ: 1 }, IDENTITY, pivot)(point).x).toBeGreaterThan(point.x + 8)
    expect(followHead(HEAD, { headY: -1 }, IDENTITY, pivot)(point).y).toBeGreaterThan(point.y)
    const spec = deformSpecOf('feet', { x: 43, y: 49, width: 130, height: 261 }, undefined)
    const crouched = followHead(HEAD, {}, IDENTITY, pivot, createDeform(spec, 0, 20))(point)
    expect(crouched.y).toBeCloseTo(80)
  })

  it('pops in and fades out, and only fades with reduced motion', () => {
    const at = (nowMs: number, reducedMotion = false) => layout([active('exclaim')], { nowMs, reducedMotion })[0]!
    expect(at(30).scale).toBeLessThan(0.9)
    expect(at(30).alpha).toBeLessThan(0.5)
    expect(at(1000)).toMatchObject({ scale: 1, alpha: 1 })
    expect(at(2150).alpha).toBeLessThan(0.3)
    expect(at(30, true).scale).toBe(1)
    expect(at(2150, true).scale).toBe(1)
    expect(at(30, true).alpha).toBeLessThan(0.5)
    expect(at(400, true).ms).toBe(at(1400, true).ms)
  })
})

describe('a press on a mark', () => {
  it('goes through: the canvas takes no mouse and is no part of her body', () => {
    expect(readFileSync(join(stage, 'index.html'), 'utf8')).toContain('<canvas id="marks" aria-hidden="true"></canvas>')
    expect(readFileSync(join(stage, 'stage.css'), 'utf8')).toMatch(/#marks \{[^}]*pointer-events: none;/)
    // The hit region is made of the mask of the models and the bubble only.
    const app = readFileSync(join(stage, 'src', 'stage-app.ts'), 'utf8')
    const publish = app.slice(app.indexOf('function publishRegion'), app.indexOf('scene = await StageScene.create'))
    expect(publish).not.toContain('mark')
  })
})

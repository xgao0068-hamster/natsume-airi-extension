import { readFileSync } from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { ChoicesView } from './choices-view'

const items = [{ id: 'one', label: 'One' }]

/** A card whose content is `natural` wide, on a stand-in for the page. */
function shownCard(natural: number, width: number) {
  vi.stubGlobal('document', { createElement: () => ({}) })
  const writes: string[] = []
  const measure = vi.fn()
  let maxWidth = ''
  const element = {
    style: {
      left: '',
      top: '',
      get maxWidth() { return maxWidth },
      set maxWidth(value: string) {
        maxWidth = value
        writes.push(value)
      },
    },
    classList: { add: () => {}, remove: () => {} },
    replaceChildren: () => {},
    getBoundingClientRect: () => {
      measure()
      return { width: Math.min(natural, Number.parseFloat(maxWidth || 'Infinity')), height: 40 }
    },
  }
  const visible = { x: 0, y: 0, width, height: 312 }
  const context = vi.fn(() => ({ visible: { ...visible }, body: undefined, bubble: undefined, towardCenter: 'left' as const }))
  const changed = vi.fn()
  const view = new ChoicesView({ element: element as unknown as HTMLElement, context, onRectChange: changed })
  view.show(1, items)
  return { view, visible, writes, context, measure, changed }
}

describe('the width of the card of choices', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('follows the visible part when it narrows and widens', () => {
    const { view, visible, writes } = shownCard(528, 324)
    expect(view.currentRect).toMatchObject({ x: 0, width: 324 })
    view.relayout()
    Object.assign(visible, { x: 84, width: 300 })
    view.relayout()
    expect(view.currentRect).toMatchObject({ x: 84, width: 300 })
    Object.assign(visible, { x: 0, width: 640 })
    view.relayout()
    expect(view.currentRect).toMatchObject({ width: 420 })
    expect(writes).toEqual(['324px', '300px', '420px'])
  })

  it('leaves a short card at the width of its content', () => {
    expect(shownCard(120, 324).view.currentRect).toMatchObject({ width: 120 })
  })
})

describe('the card of choices in a window that moves', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('is called from a frame of the stage', () => {
    const app = readFileSync(new URL('./stage-app.ts', import.meta.url), 'utf8')
    expect(app).toMatch(/onSeatFrame:[^\n]*\{\n[^}]*choices\.follow\(\)/)
  })

  it('narrows, changes side, and widens with the part on the screen', () => {
    const { view, visible } = shownCard(528, 384)
    Object.assign(visible, { x: 84, width: 300 })
    view.follow()
    expect(view.currentRect).toMatchObject({ x: 84, width: 300 })
    expect(view.contains(383, 10)).toBe(true)
    Object.assign(visible, { x: 0 })
    view.follow()
    expect(view.currentRect).toMatchObject({ x: 0, width: 300 })
    expect(view.contains(299, 10)).toBe(true)
    Object.assign(visible, { width: 384 })
    view.follow()
    expect(view.currentRect).toMatchObject({ x: 0, width: 384 })
  })

  it('is not measured again while the part on the screen stays', () => {
    const { view, measure, changed } = shownCard(528, 384)
    view.follow()
    view.follow()
    expect(measure).toHaveBeenCalledTimes(1)
    expect(changed).toHaveBeenCalledTimes(1)
  })

  it('reads nothing while there is no card', () => {
    const { view, context, measure } = shownCard(120, 324)
    view.hide()
    context.mockClear()
    measure.mockClear()
    view.follow()
    expect(context).not.toHaveBeenCalled()
    expect(measure).not.toHaveBeenCalled()
  })
})

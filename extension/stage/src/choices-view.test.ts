import { afterEach, describe, expect, it, vi } from 'vitest'

import { ChoicesView } from './choices-view'

const items = [{ id: 'one', label: 'One' }]

/** A card whose content is `natural` wide, on a stand-in for the page. */
function shownCard(natural: number, width: number) {
  vi.stubGlobal('document', { createElement: () => ({}) })
  const writes: string[] = []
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
    getBoundingClientRect: () => ({ width: Math.min(natural, Number.parseFloat(maxWidth || 'Infinity')), height: 40 }),
  }
  const visible = { x: 0, y: 0, width, height: 312 }
  const view = new ChoicesView({
    element: element as unknown as HTMLElement,
    context: () => ({ visible, body: undefined, bubble: undefined, towardCenter: 'left' }),
    onRectChange: () => {},
  })
  view.show(1, items)
  return { view, visible, writes }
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

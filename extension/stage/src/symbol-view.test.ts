import type { Streak } from './speed-lines'

import { describe, expect, it } from 'vitest'

import { SymbolView } from './symbol-view'

const WINDOW = { width: 216, height: 312 }
const STREAK: Streak = { from: { x: 1, y: 1 }, to: { x: 9, y: 9 }, alpha: 1, width: 2 }

/** A canvas with a context that draws nothing. */
function canvas() {
  const context = new Proxy({}, { get: () => () => {}, set: () => true })
  return { width: 300, height: 150, style: { display: '' }, getContext: () => context }
}

describe('the canvas of the marks', () => {
  it('is shown only while a mark is on it', () => {
    const element = canvas()
    const view = new SymbolView(element as unknown as HTMLCanvasElement)
    expect(element.style.display).toBe('none')
    view.draw([], WINDOW, 2)
    expect(element.style.display).toBe('none')
    view.draw([], WINDOW, 2, [STREAK])
    expect(element.style.display).toBe('')
    view.draw([], WINDOW, 2)
    expect(element.style.display).toBe('none')
    view.draw([], WINDOW, 2, [STREAK])
    view.clear(WINDOW, 2)
    expect(element.style.display).toBe('none')
  })
})

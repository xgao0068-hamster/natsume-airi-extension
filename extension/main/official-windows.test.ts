import type { Logger } from './ports'
import type { OfficialWindow } from './official-windows'

import { describe, expect, it } from 'vitest'

import { OfficialWindowHider, pickCharacterWindow } from './official-windows'
import { MemoryLogger } from './test-support'

function fakeWindow(id: number, options: { visible?: boolean, floating?: boolean, title?: boolean } = {}) {
  const state = { visible: options.visible ?? true, destroyed: false, hides: 0, shows: 0 }
  const window: OfficialWindow = {
    id,
    isVisible: () => state.visible,
    isAlwaysOnTop: () => options.floating ?? false,
    hasCharacterTitle: () => options.title ?? false,
    hide: () => {
      state.hides += 1
      state.visible = false
    },
    show: () => {
      state.shows += 1
      state.visible = true
    },
    isDestroyed: () => state.destroyed,
  }
  return { window, state }
}

describe('picking the official character window', () => {
  it('takes the one visible window that floats', () => {
    const character = fakeWindow(1, { floating: true })
    const settings = fakeWindow(2)
    expect(pickCharacterWindow([settings.window, character.window])).toBe(character.window)
  })

  it('takes the one with the character title when several float', () => {
    const character = fakeWindow(1, { floating: true, title: true })
    const other = fakeWindow(2, { floating: true })
    expect(pickCharacterWindow([other.window, character.window])).toBe(character.window)
  })

  it('takes none when the choice is not clear, or when nothing floats', () => {
    expect(pickCharacterWindow([fakeWindow(1, { floating: true }).window, fakeWindow(2, { floating: true }).window])).toBeUndefined()
    expect(pickCharacterWindow([fakeWindow(1).window])).toBeUndefined()
    expect(pickCharacterWindow([fakeWindow(1, { floating: true, visible: false }).window])).toBeUndefined()
    expect(pickCharacterWindow([])).toBeUndefined()
  })
})

describe('official window hider', () => {
  function hiderFor(windows: OfficialWindow[], logger: Logger = new MemoryLogger()) {
    return new OfficialWindowHider(() => windows, logger)
  }

  it('hides the character window and shows it again', () => {
    const character = fakeWindow(1, { floating: true })
    const hider = hiderFor([character.window])
    expect(hider.hide()).toBe(true)
    expect(character.state.visible).toBe(false)
    expect(hider.isHiding).toBe(true)
    hider.restore()
    expect(character.state.visible).toBe(true)
    expect(hider.isHiding).toBe(false)
  })

  it('does not hide twice, and shows only once', () => {
    const character = fakeWindow(1, { floating: true })
    const hider = hiderFor([character.window])
    hider.hide()
    hider.hide()
    expect(character.state.hides).toBe(1)
    hider.restore()
    hider.restore()
    expect(character.state.shows).toBe(1)
  })

  it('shows only the window that it hid, and leaves the others alone', () => {
    const character = fakeWindow(1, { floating: true })
    const settings = fakeWindow(2, { visible: false })
    const hider = hiderFor([character.window, settings.window])
    hider.hide()
    hider.restore()
    expect(settings.state.shows).toBe(0)
    expect(settings.state.hides).toBe(0)
  })

  it('logs one line and hides nothing when it finds no window', () => {
    const logger = new MemoryLogger()
    const hider = hiderFor([fakeWindow(1).window], logger)
    expect(hider.hide()).toBe(false)
    expect(logger.lines).toEqual(['[natsume] official-window-not-found'])
    hider.restore()
  })

  it('does not touch a window that is gone', () => {
    const character = fakeWindow(1, { floating: true })
    const hider = hiderFor([character.window])
    hider.hide()
    character.state.destroyed = true
    hider.restore()
    expect(character.state.shows).toBe(0)
  })
})

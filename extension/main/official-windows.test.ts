import type { Logger } from './ports'
import type { OfficialWindow } from './official-windows'

import { describe, expect, it } from 'vitest'

import { isChatUrl, OfficialWindowHider, pickChatWindow } from './official-windows'
import { MemoryLogger } from './test-support'

function fakeWindow(id: number, options: { visible?: boolean, main?: boolean, chat?: boolean } = {}) {
  const state = { visible: options.visible ?? true, destroyed: false, hides: 0, shows: 0 }
  const window: OfficialWindow = {
    id,
    isVisible: () => state.visible,
    isMainPage: () => options.main ?? false,
    isChatPage: () => options.chat ?? false,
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

describe('picking the official chat window', () => {
  it('takes the one chat page, and none for zero or two', () => {
    const chat = fakeWindow(1, { chat: true })
    expect(pickChatWindow([fakeWindow(2).window, chat.window])).toBe(chat.window)
    expect(pickChatWindow([fakeWindow(2).window])).toBeUndefined()
    expect(pickChatWindow([chat.window, fakeWindow(3, { chat: true }).window])).toBeUndefined()
  })

  it('leaves out the window that was hidden and a destroyed one', () => {
    const hidden = fakeWindow(1, { chat: true })
    const gone = fakeWindow(2, { chat: true })
    gone.state.destroyed = true
    expect(pickChatWindow([hidden.window, gone.window], hidden.window)).toBeUndefined()
  })
})

describe('the chat routes of the official app', () => {
  it('takes the chat window and the floating chat, with or without a query', () => {
    for (const url of ['file:///home/user/app/index.html#/chat', 'file:///home/user/app/index.html#/chat-floating', 'http://localhost:5173/#/chat?x=1', 'file:///a.html#/chat-floating/'])
      expect(isChatUrl(url), url).toBe(true)
  })

  it('takes no other route', () => {
    for (const url of ['file:///a.html#/', 'file:///a.html#/settings', 'file:///a.html#/chat-history', 'file:///a.html#/chatty', 'file:///a.html#/settings/chat', 'file:///a.html'])
      expect(isChatUrl(url), url).toBe(false)
  })
})

describe('two chat windows', () => {
  const chat = (id: number, options: { visible?: boolean, focused?: boolean, at?: number }) => ({
    ...fakeWindow(id, { chat: true, visible: options.visible }).window,
    isFocused: () => options.focused ?? false,
    focusedAt: () => options.at,
  })

  it('takes the one that has the focus, then the visible one, then the one that was used last', () => {
    const focused = chat(1, { focused: true, at: 1 })
    expect(pickChatWindow([chat(2, { at: 5 }), focused])).toBe(focused)
    const shown = chat(3, { visible: true, at: 1 })
    expect(pickChatWindow([chat(4, { visible: false, at: 5 }), shown])).toBe(shown)
    const used = chat(5, { visible: false, at: 7 })
    expect(pickChatWindow([used, chat(6, { visible: false, at: 2 })])).toBe(used)
  })

  it('brings the picked one in front', () => {
    let fronted = 0
    const window = { ...fakeWindow(1, { chat: true }).window, bringToFront: () => {
      fronted += 1
    } }
    const hider = new OfficialWindowHider(() => [window], new MemoryLogger())
    expect(hider.openChat()).toBe(true)
    expect(fronted).toBe(1)
  })
})

describe('official window hider', () => {
  function hiderFor(windows: OfficialWindow[], logger: Logger = new MemoryLogger()) {
    return new OfficialWindowHider(() => windows, logger)
  }

  it('hides the character window and shows it again', () => {
    const character = fakeWindow(1, { main: true })
    const hider = hiderFor([character.window])
    expect(hider.hide()).toBe(true)
    expect(character.state.visible).toBe(false)
    expect(hider.isHiding).toBe(true)
    hider.restore()
    expect(character.state.visible).toBe(true)
    expect(hider.isHiding).toBe(false)
  })

  it('does not hide twice, and shows only once', () => {
    const character = fakeWindow(1, { main: true })
    const hider = hiderFor([character.window])
    hider.hide()
    hider.hide()
    expect(character.state.hides).toBe(1)
    hider.restore()
    hider.restore()
    expect(character.state.shows).toBe(1)
  })

  it('hides the window again, fully transparent, after the official app showed it', () => {
    const character = fakeWindow(1, { main: true })
    let opacity = 1
    const window = { ...character.window, getOpacity: () => opacity, setOpacity: (value: number) => {
      opacity = value
    } }
    const hider = hiderFor([window])
    hider.hide()
    character.state.visible = true
    opacity = 1
    expect(hider.hide()).toBe(true)
    expect([character.state.visible, character.state.hides, opacity]).toEqual([false, 2, 0])
    hider.restore()
    expect(opacity).toBe(1)
  })

  it('shows only the window that it hid, and leaves the others alone', () => {
    const character = fakeWindow(1, { main: true })
    const settings = fakeWindow(2, { visible: false })
    const hider = hiderFor([character.window, settings.window])
    hider.hide()
    hider.restore()
    expect(settings.state.shows).toBe(0)
    expect(settings.state.hides).toBe(0)
  })

  it('hides nothing without a main window that is shown', () => {
    const other = fakeWindow(1)
    const unshown = fakeWindow(2, { main: true, visible: false })
    const logger = new MemoryLogger()
    const hider = hiderFor([other.window, unshown.window], logger)
    expect(hider.hide()).toBe(false)
    expect(hider.isHiding).toBe(false)
    hider.restore()
    expect([other.state.hides, unshown.state.hides, unshown.state.shows]).toEqual([0, 0, 0])
    expect(logger.lines).toEqual([])
  })

  it('makes a window that is not on the screen yet transparent, and keeps the opacity that it had', () => {
    const character = fakeWindow(1, { main: true, visible: false })
    let opacity = 0.8
    const window = { ...character.window, getOpacity: () => opacity, setOpacity: (value: number) => {
      opacity = value
    } }
    const hider = hiderFor([window])
    expect(hider.hide()).toBe(false)
    // Again: its own 0 is not read as the opacity to give back.
    hider.hide()
    expect([opacity, character.state.hides]).toEqual([0, 0])
    character.state.visible = true
    expect(hider.hide()).toBe(true)
    expect(character.state.visible).toBe(false)
    hider.restore()
    expect([opacity, character.state.shows]).toEqual([0.8, 1])
  })

  it('leaves the window hidden for the next version, which shows it again later', () => {
    const character = fakeWindow(1, { main: true })
    let opacity = 1
    const window = { ...character.window, getOpacity: () => opacity, setOpacity: (value: number) => {
      opacity = value
    } }
    const old = hiderFor([window])
    old.hide()
    old.handOver()
    old.restore()
    expect([character.state.shows, opacity]).toEqual([0, 0])

    const next = hiderFor([window])
    expect(next.isHiding).toBe(true)
    expect(next.hide()).toBe(true)
    expect(character.state.hides).toBe(1)
    next.restore()
    expect([character.state.shows, opacity]).toEqual([1, 1])
    expect(hiderFor([window]).isHiding).toBe(false)
  })

  it('takes over nothing that was not hidden, as with --start-hidden', () => {
    const unshown = fakeWindow(1, { main: true, visible: false })
    let opacity = 1
    const window = { ...unshown.window, getOpacity: () => opacity, setOpacity: (value: number) => {
      opacity = value
    } }
    const old = hiderFor([window])
    old.hide()
    old.handOver()
    // The next version would take a 0 for the opacity of the window.
    expect(opacity).toBe(1)
    const next = hiderFor([window])
    expect(next.isHiding).toBe(false)
    next.restore()
    expect(unshown.state.shows).toBe(0)
  })

  it('does not touch a window that is gone', () => {
    const character = fakeWindow(1, { main: true })
    const hider = hiderFor([character.window])
    hider.hide()
    character.state.destroyed = true
    hider.restore()
    expect(character.state.shows).toBe(0)
  })
})

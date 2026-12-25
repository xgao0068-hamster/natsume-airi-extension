import type { Logger } from './ports'
import type { OfficialWindow } from './official-windows'

import { describe, expect, it } from 'vitest'

import { isChatUrl, OfficialWindowHider, pickCharacterWindow, pickChatWindow } from './official-windows'
import { MemoryLogger } from './test-support'

function fakeWindow(id: number, options: { visible?: boolean, floating?: boolean, title?: boolean, chat?: boolean } = {}) {
  const state = { visible: options.visible ?? true, destroyed: false, hides: 0, shows: 0 }
  const window: OfficialWindow = {
    id,
    isVisible: () => state.visible,
    isAlwaysOnTop: () => options.floating ?? false,
    hasCharacterTitle: () => options.title ?? false,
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

describe('a window that shows up late', () => {
  it('is taken only with the character title', () => {
    const notice = fakeWindow(1, { floating: true })
    expect(pickCharacterWindow([notice.window], { titledOnly: true })).toBeUndefined()
    const character = fakeWindow(2, { floating: true, title: true })
    expect(pickCharacterWindow([notice.window, character.window], { titledOnly: true })).toBe(character.window)
  })

  it('is never a chat page', () => {
    expect(pickCharacterWindow([fakeWindow(1, { floating: true, chat: true }).window])).toBeUndefined()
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

describe('a hidden window that goes on drawing', () => {
  const start = { x: 100, y: 200, width: 450, height: 600 }
  const wider = { ...start, width: 451 }
  /** Lets the check read an answer that was just given. */
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0))

  function setup() {
    const { window: base, state } = fakeWindow(1, { floating: true })
    let bounds = { ...start }
    const sizes: Array<typeof start> = []
    const checks: Array<(frames: number | undefined) => void> = []
    const window: OfficialWindow = {
      ...base,
      getBounds: () => ({ ...bounds }),
      setBounds: (next) => {
        bounds = { ...next }
        sizes.push({ ...next })
      },
      countFrames: () => new Promise(resolve => checks.push(resolve)),
    }
    const logger = new MemoryLogger()
    const hider = new OfficialWindowHider(() => [window], logger)
    const answer = async (frames: number | undefined) => {
      checks.at(-1)!(frames)
      await settle()
    }
    const warnings = () => logger.lines.filter(line => !line.includes('official-window-hidden') && !line.includes('official-window-restored'))
    return { hider, window, state, sizes, checks, answer, warnings, bounds: () => bounds }
  }

  it('makes the window one wider after the hide, and sets exactly the old bounds again', async () => {
    const { hider, sizes, checks, answer, warnings, bounds } = setup()
    hider.hide()
    expect(sizes).toEqual([wider, start])
    await answer(0)
    expect(checks).toHaveLength(1)
    expect(sizes).toHaveLength(2)
    expect(bounds()).toEqual(start)
    expect(warnings()).toEqual([])
  })

  it('does nothing more while the window stays hidden', () => {
    const { hider, sizes, checks } = setup()
    hider.hide()
    hider.hide()
    hider.hide()
    expect(sizes).toHaveLength(2)
    expect(checks).toHaveLength(1)
  })

  it('does it again, with a new check, after the official app showed the window', async () => {
    const { hider, state, sizes, checks, answer } = setup()
    hider.hide()
    await answer(0)
    state.visible = true
    hider.hide()
    expect(state.visible).toBe(false)
    expect(sizes).toEqual([wider, start, wider, start])
    expect(checks).toHaveLength(2)
  })

  it('changes the size again while the page draws, and stops when it is still', async () => {
    const { hider, sizes, checks, answer, warnings } = setup()
    hider.hide()
    await answer(30)
    expect(sizes).toEqual([wider, start, wider, start])
    await answer(1)
    expect(checks).toHaveLength(2)
    expect(sizes).toHaveLength(4)
    expect(warnings()).toEqual([])
  })

  it('gives up after three tries with one line, also when the frames cannot be read', async () => {
    for (const frames of [72, undefined]) {
      const { hider, sizes, checks, answer, warnings, bounds } = setup()
      hider.hide()
      for (let index = 0; index < 3; index += 1)
        await answer(frames)
      expect(checks).toHaveLength(3)
      expect(sizes).toHaveLength(6)
      expect(bounds()).toEqual(start)
      expect(warnings()).toEqual(['[natsume] official-window-still-drawing'])
    }
  })

  it('leaves the size alone once the window is restored', async () => {
    const { hider, sizes, answer, warnings, bounds } = setup()
    hider.hide()
    hider.restore()
    await answer(60)
    expect(sizes).toHaveLength(2)
    expect(bounds()).toEqual(start)
    expect(warnings()).toEqual([])
  })

  it('leaves a window alone that the official app shows during the check', async () => {
    const { hider, state, sizes, answer, warnings } = setup()
    hider.hide()
    state.visible = true
    await answer(60)
    expect(sizes).toHaveLength(2)
    expect(warnings()).toEqual([])
  })

  it('does not touch a window that is destroyed during the check', async () => {
    const { hider, state, sizes, answer, warnings } = setup()
    hider.hide()
    state.destroyed = true
    await answer(undefined)
    expect(sizes).toHaveLength(2)
    expect(warnings()).toEqual([])
    expect(() => hider.restore()).not.toThrow()
  })

  it('keeps the window hidden when the size cannot be changed', () => {
    const { window, state } = fakeWindow(1, { floating: true })
    const logger = new MemoryLogger()
    const hider = new OfficialWindowHider(() => [{ ...window, getBounds: () => start, setBounds: () => {
      throw new Error('gone')
    } }], logger)
    expect(hider.hide()).toBe(true)
    expect(state.visible).toBe(false)
    expect(logger.lines).toContain('[natsume] official-window-resize-failed')
  })

  it('leaves the size of the character window alone when the chat is opened', () => {
    const { window, sizes } = setup()
    const chat = fakeWindow(2, { chat: true })
    const hider = new OfficialWindowHider(() => [window, chat.window], new MemoryLogger())
    hider.hide()
    expect(hider.openChat()).toBe(true)
    expect(sizes).toHaveLength(2)
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'

import { readAiriChatState } from './airi-chat-state'

interface Stores {
  chat?: Record<string, unknown>
  session?: Record<string, unknown>
  card?: Record<string, unknown>
}

/** The stores of the official page. A part that is given as `undefined` is not there. */
function page(stores: Stores = {}): void {
  const all: Stores = {
    chat: { sending: false, pendingQueuedSendCount: 0, activeChatReady: true },
    session: { isReady: true, activeSessionId: 'session-1' },
    card: { ready: true },
    ...stores,
  }
  const map = new Map<string, unknown>()
  for (const [id, store] of [['chat', all.chat], ['chat-session', all.session], ['airi-card', all.card]] as const) {
    if (store)
      map.set(id, store)
  }
  vi.stubGlobal('document', { querySelector: () => ({ __vue_app__: { config: { globalProperties: { $pinia: { _s: map } } } } }) })
}

const chat = (over: Record<string, unknown>) => ({ sending: false, pendingQueuedSendCount: 0, activeChatReady: true, ...over })

afterEach(() => vi.unstubAllGlobals())

describe('the state of the official chat', () => {
  it('is idle when the selected chat can answer and nothing runs', () => {
    page()
    expect(readAiriChatState()).toBe('idle')
  })

  it('is answering while a turn runs or waits, also when the selected chat cannot answer', () => {
    page({ chat: chat({ sending: true, activeChatReady: false }) })
    expect(readAiriChatState()).toBe('answering')
    page({ chat: chat({ pendingQueuedSendCount: 1 }) })
    expect(readAiriChatState()).toBe('answering')
  })

  it('says that no chat is selected, or that the chat has no model', () => {
    page({ session: { isReady: true, activeSessionId: '' }, chat: chat({ activeChatReady: false }) })
    expect(readAiriChatState()).toBe('no-session')
    page({ chat: chat({ activeChatReady: false }) })
    expect(readAiriChatState()).toBe('no-model')
  })

  it('does not know while the stores load', () => {
    page({ session: { isReady: false, activeSessionId: '' }, chat: chat({ activeChatReady: false }) })
    expect(readAiriChatState()).toBe('unknown')
    page({ card: { ready: false }, chat: chat({ activeChatReady: false }) })
    expect(readAiriChatState()).toBe('unknown')
  })

  it('does not know when a store or a member is not there', () => {
    for (const stores of [{ chat: undefined }, { session: undefined }, { card: undefined }]) {
      page(stores)
      expect(readAiriChatState()).toBe('unknown')
    }
    for (const member of ['sending', 'pendingQueuedSendCount', 'activeChatReady']) {
      page({ chat: chat({ [member]: undefined }) })
      expect(readAiriChatState(), member).toBe('unknown')
    }
    vi.stubGlobal('document', { querySelector: () => null })
    expect(readAiriChatState()).toBe('unknown')
  })

  it('uses nothing from outside its own body, because it goes to the page as text', () => {
    page()
    // eslint-disable-next-line no-new-func
    const alone = new Function(`return (${readAiriChatState.toString()})()`) as () => string
    expect(alone()).toBe('idle')
  })
})

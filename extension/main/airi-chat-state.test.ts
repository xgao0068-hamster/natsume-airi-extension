import { afterEach, describe, expect, it, vi } from 'vitest'

import { officialVoiceReader, readAiriChatState, readAiriOfficialVoice, readAiriOfficialVoiceFromStores } from './airi-chat-state'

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

describe('whether the official voice is on', () => {
  interface Voice {
    enabled?: boolean
    global?: string
    own?: string
    members?: string[]
  }

  /** AIRI 0.17.3: the settings are in the stores, and the key of 0.16.2 is still there with its old value. */
  function page0173({ enabled = true, global = 'speech-noop', own, members = ['card-1'] }: Voice = {}): { asked: string[] } {
    const asked: string[] = []
    const stores = new Map<string, unknown>([
      ['speech', { enabled, activeSpeechProvider: global }],
      ['chat-session', { activeSessionId: 'session-1', characterMembersOf: () => members }],
      ['airi-card', {
        ready: true,
        activeCardId: 'card-stage',
        getModules: (id: string) => {
          asked.push(id)
          return { speech: { provider: own ?? global } }
        },
      }],
    ])
    vi.stubGlobal('document', { querySelector: () => ({ __vue_app__: { config: { globalProperties: { $pinia: { _s: stores } } } } }) })
    vi.stubGlobal('localStorage', { getItem: () => 'old-provider' })
    return { asked }
  }

  it('reads the key of localStorage on 0.16.2, as before', () => {
    expect(officialVoiceReader('0.16.2')).toBe(readAiriOfficialVoice)
    vi.stubGlobal('localStorage', { getItem: () => 'some-provider' })
    expect(readAiriOfficialVoice()).toBe('on')
    vi.stubGlobal('localStorage', { getItem: () => null })
    expect(readAiriOfficialVoice()).toBe('off')
  })

  it('does not take the old key of localStorage on 0.17.3', () => {
    page0173()
    expect(officialVoiceReader('0.17.3')).toBe(readAiriOfficialVoiceFromStores)
    expect(readAiriOfficialVoiceFromStores()).toBe('off')
  })

  it('is on when the character of the shown chat has a provider, also its own one', () => {
    page0173({ global: 'some-provider' })
    expect(readAiriOfficialVoiceFromStores()).toBe('on')
    const own = page0173({ own: 'card-provider' })
    expect(readAiriOfficialVoiceFromStores()).toBe('on')
    expect(own.asked).toEqual(['card-1'])
    page0173({ global: 'some-provider', own: 'speech-noop' })
    expect(readAiriOfficialVoiceFromStores()).toBe('off')
  })

  it('is off with the master switch off, and takes the stage character without a chat', () => {
    page0173({ enabled: false, global: 'some-provider' })
    expect(readAiriOfficialVoiceFromStores()).toBe('off')
    const empty = page0173({ members: [] })
    readAiriOfficialVoiceFromStores()
    expect(empty.asked).toEqual(['card-stage'])
  })

  it('does not know without the stores, and goes to the page as text', () => {
    vi.stubGlobal('document', { querySelector: () => null })
    expect(readAiriOfficialVoiceFromStores()).toBe('unknown')
    page0173({ own: 'card-provider' })
    // eslint-disable-next-line no-new-func
    const alone = new Function(`return (${readAiriOfficialVoiceFromStores.toString()})()`) as () => string
    expect(alone()).toBe('on')
  })
})

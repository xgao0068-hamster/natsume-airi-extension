import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { installSessionGuard, removeSessionGuard } from './airi-session-guard'

interface Options {
  selected?: string
  card?: string
  ready?: boolean
}

/** The three stores that the guard reads, with the subscriptions of Pinia. */
function page(options: Options = {}) {
  const listeners = new Set<() => void>()
  const actions = new Set<(context: { name: string, after: (done: () => void) => void }) => void>()
  const changed = (): void => listeners.forEach(listener => listener())
  const subscribe = (listener: () => void) => {
    // Its own function for each subscription, so two with one callback are two.
    const subscription = (): void => listener()
    listeners.add(subscription)
    return () => listeners.delete(subscription)
  }
  let selected = options.selected ?? ''
  let cardId = options.card ?? 'card-a'
  const session = {
    isReady: options.ready ?? true,
    get activeSessionId() { return selected },
    set activeSessionId(value: string) {
      selected = value
      changed()
    },
    ensureCurrentSession: vi.fn(async (): Promise<string> => 'session-1'),
    $subscribe: vi.fn(),
    $onAction: (listener: Parameters<typeof actions.add>[0]) => {
      actions.add(listener)
      return () => actions.delete(listener)
    },
  }
  const card = {
    get activeCardId() { return cardId },
    set activeCardId(value: string) {
      cardId = value
      changed()
    },
    $subscribe: subscribe,
  }
  const stores = new Map<string, unknown>([
    ['chat-session', session],
    ['chat-session-selection', { $subscribe: subscribe }],
    ['airi-card', card],
  ])
  const root = { __vue_app__: { config: { globalProperties: { $pinia: { _s: stores } } } } }
  vi.stubGlobal('document', { querySelector: () => root })
  return {
    session,
    card,
    stores,
    listeners,
    action: (name: string) => actions.forEach(listener => listener({ name, after: done => done() })),
  }
}

const settle = (ms = 1000) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => vi.useFakeTimers())

afterEach(() => {
  removeSessionGuard()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the guard of the selected chat in the official main page', () => {
  it('selects the current session when the selection stays empty', async () => {
    const { session } = page()
    expect(await installSessionGuard()).toBe('installed')
    await settle(999)
    expect(session.ensureCurrentSession).not.toHaveBeenCalled()
    await settle(1)
    expect(session.activeSessionId).toBe('session-1')
  })

  it('fills a selection that is cleared later', async () => {
    const { session } = page({ selected: 'mine' })
    await installSessionGuard()
    session.activeSessionId = ''
    await settle()
    expect(session.activeSessionId).toBe('session-1')
  })

  it('leaves a selection that comes back within a second to the official app', async () => {
    const { session } = page()
    await installSessionGuard()
    await settle(500)
    session.activeSessionId = 'restored'
    await settle(5000)
    expect(session.ensureCurrentSession).not.toHaveBeenCalled()
    expect(session.activeSessionId).toBe('restored')
  })

  it('does not touch a selection that is there', async () => {
    const { session } = page({ selected: 'mine' })
    await installSessionGuard()
    await settle(5000)
    expect(session.ensureCurrentSession).not.toHaveBeenCalled()
    expect(session.activeSessionId).toBe('mine')
  })

  it('does not overwrite a chat that the user selected while the call ran', async () => {
    const { session } = page()
    let answer: (id: string) => void = () => {}
    session.ensureCurrentSession.mockImplementation(() => new Promise<string>((resolve) => {
      answer = resolve
    }))
    await installSessionGuard()
    await settle()
    session.activeSessionId = 'picked'
    answer('session-1')
    await settle(5000)
    expect(session.activeSessionId).toBe('picked')
  })

  it('does not select the session of a character that is no longer the current one', async () => {
    const { session, card } = page()
    let answer: (id: string) => void = () => {}
    session.ensureCurrentSession.mockImplementationOnce(() => new Promise<string>((resolve) => {
      answer = resolve
    }))
    session.ensureCurrentSession.mockImplementation(async () => 'session-b')
    await installSessionGuard()
    await settle()
    card.activeCardId = 'card-b'
    answer('session-a')
    await settle(0)
    expect(session.activeSessionId).toBe('')
    await settle()
    expect(session.activeSessionId).toBe('session-b')
  })

  it('does nothing without a current character, and starts when there is one', async () => {
    const { session, card } = page({ card: '' })
    await installSessionGuard()
    await settle(5000)
    expect(session.ensureCurrentSession).not.toHaveBeenCalled()
    card.activeCardId = 'card-a'
    await settle()
    expect(session.activeSessionId).toBe('session-1')
  })

  it('waits for a store that is not ready yet', async () => {
    const { session } = page({ ready: false })
    await installSessionGuard()
    await settle(3000)
    expect(session.ensureCurrentSession).not.toHaveBeenCalled()
    session.isReady = true
    await settle()
    expect(session.activeSessionId).toBe('session-1')
  })

  it.each([
    ['gives nothing', async () => ''],
    ['throws', async () => {
      throw new Error('failed')
    }],
  ])('writes nothing when the call %s, tries a few times, and again after the next change', async (_name, call) => {
    const { session, action } = page()
    session.ensureCurrentSession.mockImplementation(call)
    await installSessionGuard()
    await settle(20_000)
    expect(session.ensureCurrentSession).toHaveBeenCalledTimes(4)
    expect(session.activeSessionId).toBe('')
    session.ensureCurrentSession.mockImplementation(async () => 'session-1')
    action('activateCurrentUser')
    await settle()
    expect(session.activeSessionId).toBe('session-1')
  })

  it('waits for stores that the app makes after the page load', async () => {
    const { session, stores } = page()
    const cards = stores.get('airi-card')
    stores.delete('airi-card')
    const result = installSessionGuard()
    await settle(2000)
    stores.set('airi-card', cards)
    await settle(2000)
    expect(await result).toBe('installed')
    expect(session.activeSessionId).toBe('session-1')
  })

  it('gives a reason and does not throw when a store or the method is not there', async () => {
    const missing = page()
    missing.stores.delete('chat-session')
    const noStore = installSessionGuard()
    await settle(60_000)
    expect(await noStore).toBe('no-store')

    const changed = page()
    changed.stores.set('chat-session', { isReady: true, activeSessionId: '' })
    const noMethod = installSessionGuard()
    await settle(60_000)
    expect(await noMethod).toBe('no-method')

    vi.stubGlobal('document', { querySelector: () => null })
    const noApp = installSessionGuard()
    await settle(60_000)
    expect(await noApp).toBe('no-app')
  })

  it('is installed once in a page, and again after it is removed', async () => {
    const first = page()
    expect(await installSessionGuard()).toBe('installed')
    expect(await installSessionGuard()).toBe('already')
    expect(first.listeners.size).toBe(2)
    removeSessionGuard()
    expect(first.listeners.size).toBe(0)
    await settle(5000)
    expect(first.session.ensureCurrentSession).not.toHaveBeenCalled()
    expect(await installSessionGuard()).toBe('installed')
    await settle()
    expect(first.session.activeSessionId).toBe('session-1')
  })
})

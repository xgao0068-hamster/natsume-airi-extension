import type { OfficialProbe } from './airi-check'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { prepareAiriChat } from './airi-chat'
import { officialVoiceReader, probeAiriChatStores } from './airi-chat-state'
import { AIRI_CHECKS, AiriCheck, AiriCheckRunner, CHANNEL_FAILURES, PROBE_FALLBACK_MS, PROBE_RETRY_MS } from './airi-check'
import { FakeClock, flush, MemoryLogger } from './test-support'

afterEach(() => vi.unstubAllGlobals())

function setup(over: Partial<OfficialProbe> = {}) {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const changes = { count: 0 }
  const check = new AiriCheck(logger, () => {
    changes.count += 1
  })
  const probe: OfficialProbe = {
    mainWindow: () => ({ id: 500, visible: true }),
    chatStores: async () => 'ok',
    voice: async () => 'off',
    chatMode: async () => 'floating',
    chatWindow: async () => 'ok',
    ...over,
  }
  const runner = new AiriCheckRunner(probe, check, clock)
  const found = () => check.problems().map(problem => problem.id)
  /** Lets the retries run out. */
  async function finish(work: Promise<void>): Promise<void> {
    let done = false
    void work.then(() => {
      done = true
    })
    for (let step = 0; step < 100 && !done; step += 1) {
      await flush()
      clock.advance(PROBE_RETRY_MS)
    }
    expect(done).toBe(true)
  }
  return { clock, logger, changes, check, runner, found, finish }
}

interface Page {
  chat?: Record<string, unknown>
  speech?: Record<string, unknown>
  stored?: string | null
  buttonMode?: string | null
}

/** The official main page of one version, as the extension reads it. A part that is given as `null` is not there. */
function officialPage(version: '0.16.2' | '0.17.3', page: Page = {}): Partial<OfficialProbe> {
  const stores = new Map<string, unknown>([
    ['chat', page.chat ?? { sending: false, pendingQueuedSendCount: 0, activeChatReady: true }],
    ['chat-session', { isReady: true, activeSessionId: 'session-1', characterMembersOf: () => ['card-1'] }],
    ['airi-card', { ready: true, activeCardId: 'card-1', getModules: () => ({ speech: { provider: 'speech-noop' } }) }],
  ])
  if (version === '0.17.3')
    stores.set('speech', page.speech ?? { enabled: true, activeSpeechProvider: 'speech-noop' })
  vi.stubGlobal('document', { querySelector: () => ({ __vue_app__: { config: { globalProperties: { $pinia: { _s: stores } } } } }) })
  vi.stubGlobal('localStorage', {
    getItem: () => {
      if (page.stored === null)
        throw new Error('no storage')
      return page.stored ?? null
    },
  })
  const listeners = new Set<(event: unknown, packet: unknown) => void>()
  vi.stubGlobal('electron', {
    ipcRenderer: {
      send: (_channel: string, request: { payload: { id: string, body: { invokeId: string } } }) => {
        const { id, body: { invokeId } } = request.payload
        const receive = page.buttonMode === null ? '-receive-error-' : '-receive-'
        for (const listen of listeners)
          listen(undefined, { payload: { id: id.replace(/-send$/, `${receive}${invokeId}`), body: { invokeId, content: { mode: page.buttonMode ?? 'floating', floatingShown: false } } } })
      },
      on: (_channel: string, listen: (event: unknown, packet: unknown) => void) => {
        listeners.add(listen)
        return () => listeners.delete(listen)
      },
    },
  })
  return {
    chatStores: async () => probeAiriChatStores(),
    voice: async () => officialVoiceReader(version)(),
    chatMode: () => prepareAiriChat(false),
  }
}

describe.each(['0.16.2', '0.17.3'] as const)('the self-check on an AIRI %s page', (version) => {
  it('says nothing when all is there', async () => {
    const t = setup(officialPage(version))
    await t.finish(t.runner.run())
    expect(t.found()).toEqual([])
    expect(t.logger.lines).toEqual([])
    expect(t.changes.count).toBe(0)
  })

  it('also takes the full-screen chat mode for an answer', async () => {
    const t = setup(officialPage(version, { buttonMode: 'fullscreen' }))
    await t.finish(t.runner.run())
    expect(t.found()).toEqual([])
  })

  it('reports only the chat state when a member of the chat store is gone', async () => {
    const t = setup(officialPage(version, { chat: { sending: false, activeChatReady: true } }))
    await t.finish(t.runner.run())
    expect(t.found()).toEqual(['chat-state'])
    expect(t.logger.lines).toEqual(['[natsume] airi-check item=chat-state state=mismatch affects=ask-state'])
  })

  it('reports only the chat button when its request is refused', async () => {
    const t = setup(officialPage(version, { buttonMode: null }))
    await t.finish(t.runner.run())
    expect(t.found()).toEqual(['chat-button'])
  })

  it('reports only the voice setting when it cannot be read', async () => {
    const broken = version === '0.16.2' ? { stored: null } : { speech: { activeSpeechProvider: 'speech-noop' } }
    const t = setup(officialPage(version, broken))
    await t.finish(t.runner.run())
    expect(t.found()).toEqual(['voice-setting'])
  })
})

describe('the self-check', () => {
  it('reports only the main page when there is none, and not the items that are read in it', async () => {
    const chatStores = vi.fn(async () => 'ok' as const)
    const t = setup({ mainWindow: () => undefined, chatStores })
    await t.finish(t.runner.run())
    expect(t.found()).toEqual(['main-page'])
    expect(chatStores).not.toHaveBeenCalled()
  })

  it('waits for stores that still load, and reports them only when they never come', async () => {
    let calls = 0
    const late = setup({ chatStores: async () => (++calls < 5 ? 'loading' : 'ok') })
    await late.finish(late.runner.run())
    expect(late.found()).toEqual([])
    const never = setup({ chatStores: async () => 'loading' })
    await never.finish(never.runner.run())
    expect(never.found()).toEqual(['chat-state'])
  })

  it('takes the line away when a later run finds the item again', async () => {
    let word: 'off' | 'unknown' = 'unknown'
    const t = setup({ voice: async () => word })
    await t.finish(t.runner.run())
    expect(t.found()).toEqual(['voice-setting'])
    word = 'off'
    await t.finish(t.runner.run())
    expect(t.found()).toEqual([])
    expect(t.changes.count).toBe(2)
    expect(t.logger.lines.at(-1)).toBe('[natsume] airi-check item=voice-setting state=ok')
  })

  it('runs by itself when nothing asks for it, and stops with the layer', async () => {
    const mainWindow = vi.fn(() => undefined)
    const t = setup({ mainWindow })
    t.runner.startFallback()
    t.clock.advance(PROBE_FALLBACK_MS - 1)
    expect(mainWindow).not.toHaveBeenCalled()
    t.clock.advance(1)
    await flush()
    expect(t.found()).toEqual(['main-page'])

    const stopped = setup({ chatStores: async () => 'loading' })
    const run = stopped.runner.run()
    await flush()
    stopped.runner.stop()
    await run
    expect(stopped.clock.pending).toBe(0)
    expect(stopped.found()).toEqual([])
  })

  it('looks at the chat window after an open, and not in the full-screen mode', async () => {
    const chatWindow = vi.fn(async () => 'bad' as const)
    const t = setup({ chatWindow })
    await t.runner.chatOpened(true)
    expect(chatWindow).toHaveBeenCalledWith('floating')
    expect(t.found()).toEqual(['chat-window'])
    const full = vi.fn(async () => 'bad' as const)
    const other = setup({ chatMode: async () => 'fullscreen', chatWindow: full })
    await other.runner.chatOpened(true)
    expect(full).not.toHaveBeenCalled()
  })

  it('counts an open that failed only when the next one finds the same', async () => {
    let state: 'ok' | 'bad' = 'bad'
    const t = setup({ chatWindow: async () => state })
    await t.runner.chatOpened(false)
    expect(t.found()).toEqual([])
    state = 'ok'
    await t.runner.chatOpened(false)
    state = 'bad'
    await t.runner.chatOpened(false)
    expect(t.found()).toEqual([])
    await t.runner.chatOpened(false)
    expect(t.found()).toEqual(['chat-window'])
  })

  it.each([
    ['config-unreadable:Error', ['token-file']],
    ['config-invalid', ['token-file']],
    ['tls-not-supported', ['token-file']],
    ['auth-rejected', ['channel']],
    ['announce-timeout', ['channel']],
    ['closed', []],
    ['connect-timeout', []],
    ['heartbeat-timeout', []],
  ])('judges the channel failure %s when it comes again and again', (cause, expected) => {
    const t = setup()
    for (let time = 1; time < CHANNEL_FAILURES; time += 1)
      t.check.channelFailed(cause)
    expect(t.found()).toEqual([])
    t.check.channelFailed(cause)
    expect(t.found()).toEqual(expected)
    t.check.channelReady()
    expect(t.found()).toEqual([])
  })

  it('starts the count of channel failures again after another cause or a ready channel', () => {
    const t = setup()
    for (const between of [() => t.check.channelFailed('closed'), () => t.check.channelReady()]) {
      for (let time = 1; time < CHANNEL_FAILURES; time += 1)
        t.check.channelFailed('auth-rejected')
      between()
    }
    t.check.channelFailed('auth-rejected')
    expect(t.found()).toEqual([])
  })

  it('takes the word of the session guard', () => {
    for (const word of ['no-app', 'no-store', 'no-method']) {
      const t = setup()
      t.check.sessionGuard(word)
      expect(t.found(), word).toEqual(['current-chat'])
    }
    for (const word of ['installed', 'already', 'stopped', 'failed']) {
      const t = setup()
      t.check.sessionGuard(word)
      expect(t.found(), word).toEqual([])
    }
  })

  it('names every item and what stops without it, in the order of the list', () => {
    const t = setup()
    for (const { id } of [...AIRI_CHECKS].reverse())
      t.check.set(id, 'bad')
    expect(t.check.problems()).toEqual(AIRI_CHECKS.map(({ id, name, effect }) => ({ id, name, effect })))
  })
})

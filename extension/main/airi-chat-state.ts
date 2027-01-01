import type { AiriChatState } from '../shared'

/**
 * Reads, in the page of the official main window (AIRI 0.16.2 and 0.17.3), whether a question can be answered now.
 *
 * The official bridge drops an `input:text` of a chat that cannot answer, and a failed turn sends nothing on the
 * channel. So the sender of a question can only learn of both from the page. This reads the official stores and
 * changes nothing. It makes no store of its own.
 *
 * - `unknown`: a store or a member is not there, or the stores still load. The sender waits as it did before.
 * - `answering`: a turn runs or waits in this window. It is any turn, not only the one of the sender.
 * - `no-session`: no chat is selected.
 * - `no-model`: the selected chat has no usable model.
 * - `idle`: the selected chat can answer, and nothing runs.
 *
 * The function is sent to the page as its source text, so it uses nothing from outside its own body.
 * Only one of these words leaves the page.
 */
export function readAiriChatState(): AiriChatState {
  try {
    const scope = globalThis as typeof globalThis & { document?: { querySelector: (selector: string) => unknown } }
    const root = scope.document?.querySelector('#app') as { __vue_app__?: { config?: { globalProperties?: { $pinia?: { _s?: Map<string, unknown> } } } } } | null | undefined
    const stores = root?.__vue_app__?.config?.globalProperties?.$pinia?._s
    const chat = stores?.get('chat') as { sending?: unknown, pendingQueuedSendCount?: unknown, activeChatReady?: unknown } | undefined
    const session = stores?.get('chat-session') as { isReady?: unknown, activeSessionId?: unknown } | undefined
    const card = stores?.get('airi-card') as { ready?: unknown } | undefined
    if (!chat || !session || !card)
      return 'unknown'
    if (typeof chat.sending !== 'boolean' || typeof chat.pendingQueuedSendCount !== 'number'
      || typeof chat.activeChatReady !== 'boolean' || typeof session.activeSessionId !== 'string') {
      return 'unknown'
    }
    // Before the cards and the sessions are ready, the official readiness is a guess of another store.
    if (session.isReady !== true || card.ready !== true)
      return 'unknown'
    // Before the readiness of the selected chat: a turn that runs is not stopped by a change of the selection.
    if (chat.sending || chat.pendingQueuedSendCount > 0)
      return 'answering'
    if (!session.activeSessionId)
      return 'no-session'
    return chat.activeChatReady ? 'idle' : 'no-model'
  }
  catch {
    return 'unknown'
  }
}

/**
 * Looks, in the page of the official main window, whether the stores and members that `readAiriChatState` reads
 * are there. It is for the self-check at a start. `loading`: a store is not made yet, so it says nothing so far.
 *
 * The function is sent to the page as its source text, so it uses nothing from outside its own body.
 */
export function probeAiriChatStores(): 'ok' | 'bad' | 'loading' {
  try {
    const scope = globalThis as typeof globalThis & { document?: { querySelector: (selector: string) => unknown } }
    const root = scope.document?.querySelector('#app') as { __vue_app__?: { config?: { globalProperties?: { $pinia?: { _s?: Map<string, unknown> } } } } } | null | undefined
    const stores = root?.__vue_app__?.config?.globalProperties?.$pinia?._s
    const chat = stores?.get('chat') as { sending?: unknown, pendingQueuedSendCount?: unknown, activeChatReady?: unknown } | undefined
    const session = stores?.get('chat-session') as { isReady?: unknown, activeSessionId?: unknown } | undefined
    const card = stores?.get('airi-card') as { ready?: unknown } | undefined
    if (!chat || !session || !card)
      return 'loading'
    return typeof chat.sending === 'boolean' && typeof chat.pendingQueuedSendCount === 'number'
      && typeof chat.activeChatReady === 'boolean' && typeof session.activeSessionId === 'string'
      && typeof session.isReady === 'boolean' && typeof card.ready === 'boolean'
      ? 'ok'
      : 'bad'
  }
  catch {
    return 'bad'
  }
}

/**
 * Reads, in the page of the official main window (AIRI 0.16.2), whether the official voice is on. Only one
 * word leaves the page. `speech-noop`, and no choice at all, mean off.
 *
 * The function is sent to the page as its source text, so it uses nothing from outside its own body.
 */
export function readAiriOfficialVoice(): 'on' | 'off' | 'unknown' {
  try {
    const storage = (globalThis as unknown as { localStorage: { getItem: (key: string) => string | null } }).localStorage
    const provider = storage.getItem('settings/speech/active-provider')?.replace(/^"|"$/g, '')
    return !provider || provider === 'speech-noop' ? 'off' : 'on'
  }
  catch {
    return 'unknown'
  }
}

/**
 * The same question for AIRI 0.17.3. That version keeps its settings in IndexedDB, and the key of 0.16.2 in
 * `localStorage` stays as it was before the update, so it must not be read. As the official stage does, this
 * reads the master switch of speech, and then the provider of the character of the chat that the window shows.
 * A character can have its own provider. Only one word leaves the page.
 *
 * The function is sent to the page as its source text, so it uses nothing from outside its own body.
 */
export function readAiriOfficialVoiceFromStores(): 'on' | 'off' | 'unknown' {
  try {
    const scope = globalThis as typeof globalThis & { document?: { querySelector: (selector: string) => unknown } }
    const root = scope.document?.querySelector('#app') as { __vue_app__?: { config?: { globalProperties?: { $pinia?: { _s?: Map<string, unknown> } } } } } | null | undefined
    const stores = root?.__vue_app__?.config?.globalProperties?.$pinia?._s
    const speech = stores?.get('speech') as { enabled?: unknown, activeSpeechProvider?: unknown } | undefined
    const session = stores?.get('chat-session') as { activeSessionId?: unknown, characterMembersOf?: (id: unknown) => unknown } | undefined
    const card = stores?.get('airi-card') as { ready?: unknown, activeCardId?: unknown, getModules?: (id: string) => { speech?: { provider?: unknown } } } | undefined
    if (!speech || !session || !card || typeof speech.enabled !== 'boolean' || typeof speech.activeSpeechProvider !== 'string'
      || typeof session.characterMembersOf !== 'function' || typeof card.getModules !== 'function' || card.ready !== true) {
      return 'unknown'
    }
    if (!speech.enabled)
      return 'off'
    const members = session.characterMembersOf(session.activeSessionId)
    const characterId: unknown = (Array.isArray(members) ? members[0] : undefined) || card.activeCardId
    const provider = typeof characterId === 'string' && characterId
      ? card.getModules(characterId).speech?.provider
      : speech.activeSpeechProvider
    if (typeof provider !== 'string')
      return 'unknown'
    return !provider || provider === 'speech-noop' ? 'off' : 'on'
  }
  catch {
    return 'unknown'
  }
}

/** The reader of the official voice for the version of the app that runs. */
export function officialVoiceReader(appVersion: string): () => 'on' | 'off' | 'unknown' {
  return appVersion.startsWith('0.16.') ? readAiriOfficialVoice : readAiriOfficialVoiceFromStores
}

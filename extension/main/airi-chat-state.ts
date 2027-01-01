import type { AiriChatState } from '../shared'

/**
 * Reads, in the page of the official main window (AIRI 0.16.2), whether a question can be answered now.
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

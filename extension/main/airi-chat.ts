export type AiriChatMode = 'legacy' | 'floating'

/**
 * The two Eventa requests that AIRI 0.16.2 and 0.17.3 register for their character page.
 * Use the renderer bridge so the host sees the same window sender as when the
 * chat button is pressed. The floating button toggles, so query its state first.
 *
 * With `open` false nothing is opened: it only asks. Then the answer is the mode, also the full-screen one, and
 * `false` when the request got no answer that is known. The self-check uses this.
 */
export function prepareAiriChat(open = true): Promise<AiriChatMode | 'fullscreen' | false> {
  const bridge = (globalThis as typeof globalThis & {
    electron?: {
      ipcRenderer: {
        send: (channel: string, packet: unknown) => void
        on: (channel: string, handler: (event: unknown, packet: {
          payload?: { id?: string, body?: { invokeId?: string, content?: unknown } }
        }) => void) => () => void
      }
    }
  }).electron?.ipcRenderer
  if (!bridge)
    return Promise.resolve(false)

  const invoke = (operation: 'open' | 'get-button-state'): Promise<unknown> => {
    return new Promise((resolve, reject) => {
      const channel = 'eventa-message'
      const tag = `eventa:invoke:electron:windows:chat:${operation}`
      const invokeId = globalThis.crypto.randomUUID()
      const stop = bridge.on(channel, (_event, packet) => {
        if (packet.payload?.body?.invokeId !== invokeId)
          return
        switch (packet.payload.id) {
          case `${tag}-receive-${invokeId}`:
            close()
            resolve(packet.payload.body.content)
            break
          case `${tag}-receive-error-${invokeId}`:
            close()
            reject(new Error('airi-chat-request-failed'))
        }
      })
      const timer = setTimeout(() => {
        close()
        reject(new Error('airi-chat-request-timeout'))
      }, 1500)
      function close(): void {
        clearTimeout(timer)
        stop()
      }
      const type = `${tag}-send`
      const payload = { id: type, type: 'event', invokeType: 0, body: { invokeId } }
      try {
        bridge.send(channel, { id: invokeId, type, payload, timestamp: Date.now() })
      }
      catch (error) {
        close()
        reject(error)
      }
    })
  }

  return (async () => {
    const state = await invoke('get-button-state') as { mode?: string, floatingShown?: boolean } | undefined
    if (!open)
      return state?.mode === 'legacy' || state?.mode === 'floating' || state?.mode === 'fullscreen' ? state.mode : false
    if (state?.mode === 'legacy' || (state?.mode === 'floating' && state.floatingShown === false))
      await invoke('open')
    return state?.mode === 'legacy' || state?.mode === 'floating' ? state.mode : false
  })().catch(() => false)
}

/**
 * Looks whether the page of a chat window has the box that `fillAiriChatComposer` fills. It changes nothing.
 *
 * The function is sent to the page as its source text, so it uses nothing from outside its own body.
 */
export function hasAiriChatComposer(): boolean {
  const scope = globalThis as unknown as { document: { querySelector: (selector: string) => unknown } }
  return Boolean(scope.document.querySelector('.chat-composer textarea'))
}

// The floating page can restore focus to its fold button when the window becomes active.
export const focusAiriChatComposer = `(() => {
  const editor = document.querySelector('.chat-composer textarea:not(:disabled)')
  if (editor?.getClientRects().length)
    editor.focus({ preventScroll: true })
})()`

/** What became of a question for the chat box. `draft`: words of yours are in it, and they are left alone. */
export type ChatFill = 'filled' | 'draft' | 'missing'

/**
 * Puts a question into the chat box of the official chat page, and does not send it. The text goes in as if you
 * typed it, so the page knows of it. Words that are in the box stay: then nothing is put in.
 *
 * The floating chat can fold its box away. It is then at no height and `visibility: hidden`, and still has a
 * rectangle. Such a box is opened with its button first. A box that you cannot see is `missing`.
 *
 * The function is sent to the page as its source text, so it uses nothing from outside its own body.
 */
export async function fillAiriChatComposer(text: string): Promise<ChatFill> {
  type Editor = {
    value: string
    focus: (options?: { preventScroll?: boolean }) => void
    getClientRects: () => { length: number }
    dispatchEvent: (event: unknown) => boolean
  }
  const scope = globalThis as unknown as {
    document: { querySelector: (selector: string) => unknown }
    getComputedStyle: (element: unknown) => { visibility: string }
    HTMLTextAreaElement: { prototype: object }
    Event: new (type: string, options: { bubbles: boolean }) => unknown
  }
  const editor = scope.document.querySelector('.chat-composer textarea:not(:disabled)') as Editor | null
  if (!editor)
    return 'missing'
  const seen = (): boolean => editor.getClientRects().length > 0 && scope.getComputedStyle(editor).visibility !== 'hidden'
  if (!seen()) {
    const unfold = scope.document.querySelector('.chat-composer-tab[aria-expanded="false"]') as { click: () => void } | null
    if (!unfold)
      return 'missing'
    unfold.click()
    // The page draws it again, and folds it open with a transition.
    for (let wait = 0; wait < 10 && !seen(); wait += 1)
      await new Promise<void>(resolve => setTimeout(resolve, 50))
    if (!seen())
      return 'missing'
  }
  if (editor.value.trim() !== '')
    return 'draft'
  // The setter of the element itself: a setter that the framework of the page put on the element is passed by.
  const setter = Object.getOwnPropertyDescriptor(scope.HTMLTextAreaElement.prototype, 'value')?.set
  if (!setter)
    return 'missing'
  setter.call(editor, text)
  editor.dispatchEvent(new scope.Event('input', { bubbles: true }))
  editor.focus({ preventScroll: true })
  return editor.value === text ? 'filled' : 'missing'
}

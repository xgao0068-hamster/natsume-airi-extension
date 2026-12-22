export type AiriChatMode = 'legacy' | 'floating'

/**
 * The two Eventa requests that AIRI 0.16.2 registers for its character page.
 * Use its renderer bridge so the host sees the same window sender as when the
 * chat button is pressed. The floating button toggles, so query its state first.
 */
export function prepareAiriChat(): Promise<AiriChatMode | false> {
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
    if (state?.mode === 'legacy' || (state?.mode === 'floating' && state.floatingShown === false))
      await invoke('open')
    return state?.mode === 'legacy' || state?.mode === 'floating' ? state.mode : false
  })().catch(() => false)
}

// The floating page can restore focus to its fold button when the window becomes active.
export const focusAiriChatComposer = `(() => {
  const editor = document.querySelector('.chat-composer textarea:not(:disabled)')
  if (editor?.getClientRects().length)
    editor.focus({ preventScroll: true })
})()`

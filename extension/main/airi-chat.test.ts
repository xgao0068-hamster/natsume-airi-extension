import { afterEach, describe, expect, it, vi } from 'vitest'

import { prepareAiriChat } from './airi-chat'

function bridgeWithState(mode: 'legacy' | 'floating' | 'fullscreen', floatingShown: boolean) {
  type Payload = { id: string, body: { invokeId: string, content?: unknown } }
  type Listener = (event: unknown, reply: { payload: Payload }) => void
  const listeners = new Set<Listener>()
  const send = vi.fn((_channel: string, request: { payload: Payload }) => {
    const { id, body: { invokeId } } = request.payload
    const content = id.includes(':get-button-state-') ? { mode, floatingShown } : undefined
    for (const listen of listeners) {
      listen(undefined, { payload: { id: id.replace(/-send$/, `-receive-${invokeId}`), body: { invokeId, content } } })
    }
  })
  vi.stubGlobal('electron', {
    ipcRenderer: {
      send,
      on: (_channel: string, listen: Listener) => {
        listeners.add(listen)
        return () => listeners.delete(listen)
      },
    },
  })
  return { calls: () => send.mock.calls.map(([, request]) => request.payload.id), listeners }
}

afterEach(() => vi.unstubAllGlobals())

describe('the AIRI chat button bridge', () => {
  it('asks AIRI to unfold a folded floating chat and waits for its reply', async () => {
    const bridge = bridgeWithState('floating', false)
    expect(await prepareAiriChat()).toBe('floating')
    expect(bridge.calls()).toEqual([
      'eventa:invoke:electron:windows:chat:get-button-state-send',
      'eventa:invoke:electron:windows:chat:open-send',
    ])
    expect(bridge.listeners.size).toBe(0)
  })

  it('leaves an unfolded chat unfolded so it can just be raised', async () => {
    const bridge = bridgeWithState('floating', true)
    expect(await prepareAiriChat()).toBe('floating')
    expect(bridge.calls()).toHaveLength(1)
  })

  it('opens the legacy window using the same request as its official chat button', async () => {
    const bridge = bridgeWithState('legacy', false)
    expect(await prepareAiriChat()).toBe('legacy')
    expect(bridge.calls().at(-1)).toBe('eventa:invoke:electron:windows:chat:open-send')
  })
})

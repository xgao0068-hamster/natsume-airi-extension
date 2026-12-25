import { afterEach, describe, expect, it, vi } from 'vitest'

import { fillAiriChatComposer, prepareAiriChat } from './airi-chat'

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

/** A chat box as the page has it: a textarea whose value goes through the setter of its prototype. */
function chatPage(options: { draft?: string, shown?: boolean, absent?: boolean } = {}) {
  class TextArea {
    private text = options.draft ?? ''
    readonly events: string[] = []
    focused = false
    get value(): string {
      return this.text
    }

    set value(next: string) {
      this.text = next
    }

    focus(): void {
      this.focused = true
    }

    getClientRects(): { length: number } {
      return { length: options.shown === false ? 0 : 1 }
    }

    dispatchEvent(event: { type: string }): boolean {
      this.events.push(event.type)
      return true
    }
  }
  const editor = new TextArea()
  vi.stubGlobal('document', { querySelector: () => options.absent ? null : editor })
  vi.stubGlobal('HTMLTextAreaElement', TextArea)
  vi.stubGlobal('Event', class {
    constructor(readonly type: string) {}
  })
  return editor
}

describe('a question for the chat box', () => {
  it('goes in as typed text, and nothing sends it', () => {
    const editor = chatPage()
    expect(fillAiriChatComposer('一个问题')).toBe('filled')
    expect(editor.value).toBe('一个问题')
    // Only `input`: no key and no submit.
    expect(editor.events).toEqual(['input'])
    expect(editor.focused).toBe(true)
  })

  it('leaves words that are in the box', () => {
    const editor = chatPage({ draft: '写了一半' })
    expect(fillAiriChatComposer('一个问题')).toBe('draft')
    expect(editor.value).toBe('写了一半')
    expect(editor.events).toEqual([])
  })

  it('says when there is no box to take it', () => {
    chatPage({ absent: true })
    expect(fillAiriChatComposer('一个问题')).toBe('missing')
    chatPage({ shown: false })
    expect(fillAiriChatComposer('一个问题')).toBe('missing')
  })
})

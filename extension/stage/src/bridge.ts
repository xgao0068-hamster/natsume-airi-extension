import type { StageInbound, StageOutbound } from '../../shared/messages'

import { stageInboundChannel, stageOutboundChannel } from '../../shared/messages'

/** What the preload script gives the page. It is the only way out of the renderer. */
export interface NatsumeBridge {
  send: (message: unknown) => void
  onMessage: (callback: (message: unknown) => void) => void
}

declare global {
  interface Window {
    natsume?: NatsumeBridge
    /** The Live2D Cubism Core. The page loads it from the install folder, and the repository does not hold it. */
    Live2DCubismCore?: { Memory: { initializeAmountOfMemory: (bytes: number) => void } }
  }
}

export interface StageBridge {
  /** Sends one message. A message that does not pass the schema is dropped, so the page cannot send a wrong one. */
  send: (message: StageOutbound) => boolean
  /** Calls the callback for each message that passes the schema. A message that does not is dropped. */
  onMessage: (callback: (message: StageInbound) => void) => void
}

/** Wraps the bridge of the preload script with the checks of the shared messages. */
export function createStageBridge(api: NatsumeBridge): StageBridge {
  return {
    send(message) {
      if (!stageOutboundChannel.encode(message).ok)
        return false
      api.send(message)
      return true
    },
    onMessage(callback) {
      api.onMessage((raw) => {
        const parsed = stageInboundChannel.parse(raw)
        if (parsed.ok)
          callback(parsed.value)
      })
    },
  }
}

/** Reports a fault to the main layer. It sends a short code, never a path, a title, or a text. */
export function reportFault(bridge: StageBridge, code: string): void {
  bridge.send({ v: 1, type: 'stage.fault', message: code })
}

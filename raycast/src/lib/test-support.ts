import type { AiriChatState } from '../../../extension/shared'
import type { AskConnect } from './ask-client'
import type { Clock } from './clock'

import { AskQueue } from '../../../extension/main/ask-queue'
import { createChannelClient } from '../../../extension/main/channel-client'
import { createGuard } from '../../../extension/main/guard'
import { FakeOfficial, MemoryLogger } from '../../../extension/main/test-support'
import { controlChannel } from '../../../extension/shared'

/** A clock that moves only when the test says so. */
export class ManualClock implements Clock {
  private time = 0
  private sequence = 0
  private readonly timers = new Map<number, { at: number, run: () => void }>()

  now = (): number => this.time

  setTimeout = (run: () => void, ms: number): number => {
    this.sequence += 1
    this.timers.set(this.sequence, { at: this.time + Math.max(0, ms), run })
    return this.sequence
  }

  clearTimeout = (id: unknown): void => {
    this.timers.delete(id as number)
  }

  /** Runs the timers up to the new time, also the ones that the timers set on the way. */
  advance(ms: number): void {
    const target = this.time + ms
    for (;;) {
      let next: [number, { at: number, run: () => void }] | undefined
      for (const entry of this.timers) {
        if (entry[1].at > target)
          continue
        if (!next || entry[1].at < next[1].at || (entry[1].at === next[1].at && entry[0] < next[0]))
          next = entry
      }
      if (!next)
        break
      this.timers.delete(next[0])
      this.time = Math.max(this.time, next[1].at)
      next[1].run()
    }
    this.time = target
  }

  /** Like `advance`, with a pause for promises in each step. For code that awaits between timers. */
  async advanceAsync(ms: number, step = 10): Promise<void> {
    let left = ms
    await flushPromises()
    while (left > 0) {
      const part = Math.min(step, left)
      this.advance(part)
      left -= part
      await flushPromises()
    }
  }

  get pendingTimers(): number {
    return this.timers.size
  }
}

export async function flushPromises(rounds = 50): Promise<void> {
  for (let i = 0; i < rounds; i += 1)
    await Promise.resolve()
}

/**
 * The extension behind the control socket, without a socket: the real queue and channel client, and a fake
 * official server. What a command writes goes through the check of the control socket.
 */
export function fakeExtension(clock: ManualClock, limits?: ConstructorParameters<typeof AskQueue>[0]['limits']) {
  const official = new FakeOfficial(clock)
  const logger = new MemoryLogger()
  let state: () => Promise<AiriChatState> = async () => 'unknown'
  let config = async (): Promise<string> => JSON.stringify({ authToken: official.token })
  let channel: ReturnType<typeof createChannelClient> | undefined
  const queue = new AskQueue({ clock, logger, channel: () => channel, readState: () => state(), limits })
  channel = createChannelClient({
    readConfigText: () => config(),
    createSocket: official.createSocket,
    clock,
    logger,
    guard: createGuard({ clock, logger }),
    onAssistantMessage: () => {},
    turn: queue,
  })
  channel.start()

  const extension = {
    official,
    queue,
    /** Her control socket is not there. */
    down: false,
    /** The texts that the official app took, in their order. */
    sent: () => official.accepted.map(question => question.text),
    /** A question of another command. It gives back what takes it back. */
    hold: (text: string) => queue.submit({ text }, () => {})!,
    setState: (read: () => Promise<AiriChatState>) => {
      state = read
    },
    setConfig: (read: () => Promise<string>) => {
      config = read
    },
    connect: ((handlers) => {
      let cancel: (() => void) | undefined
      let closed = false
      const later = (run: () => void): void => queueMicrotask(() => {
        if (!closed)
          run()
      })
      if (extension.down) {
        later(() => {
          closed = true
          handlers.closed('not-running')
        })
      }
      else {
        later(handlers.connected)
      }
      return {
        write: (text) => {
          const parsed = controlChannel.parse(text.trimEnd())
          if (!parsed.ok || parsed.value.type !== 'ask')
            throw new Error('not a question that the control socket takes')
          const { text: question, opened } = parsed.value
          cancel = queue.submit({ text: question, opened }, event => later(() => handlers.line(JSON.stringify({ v: 1, ...event }))))
          if (!cancel)
            later(() => handlers.line('{"v":1,"ok":false,"reason":"busy"}'))
        },
        close: () => {
          if (closed)
            return
          closed = true
          cancel?.()
        },
      }
    }) as AskConnect,
  }
  return extension
}

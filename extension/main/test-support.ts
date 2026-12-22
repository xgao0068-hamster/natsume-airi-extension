import type { Buffer } from 'node:buffer'
import type { SocketLike } from './channel-client'
import type { Clock, Logger, TimerHandle } from './ports'
import { connect } from 'node:net'

interface PendingTimer {
  handle: number
  at: number
  callback: () => void
}

/** A clock that moves only when a test says so. */
export class FakeClock implements Clock {
  private time = 0
  private nextHandle = 1
  private timers: PendingTimer[] = []

  now = (): number => this.time

  setTimeout = (callback: () => void, delayMs: number): TimerHandle => {
    const handle = this.nextHandle++
    this.timers.push({ handle, at: this.time + Math.max(0, delayMs), callback })
    return handle
  }

  clearTimeout = (handle: TimerHandle): void => {
    this.timers = this.timers.filter(timer => timer.handle !== handle)
  }

  /** The number of timers that wait. */
  get pending(): number {
    return this.timers.length
  }

  /** Moves the time forward, and runs the timers that fall due in order. */
  advance(ms: number): void {
    const target = this.time + ms
    for (;;) {
      const due = this.timers
        .filter(timer => timer.at <= target)
        .sort((a, b) => a.at - b.at || a.handle - b.handle)[0]
      if (!due)
        break
      this.timers = this.timers.filter(timer => timer !== due)
      this.time = Math.max(this.time, due.at)
      due.callback()
    }
    this.time = target
  }

  /** Moves the time without running a timer. It stands for a callback that blocks. */
  block(ms: number): void {
    this.time += ms
  }
}

export class MemoryLogger implements Logger {
  readonly lines: string[] = []
  info = (line: string): void => {
    this.lines.push(line)
  }

  warn = (line: string): void => {
    this.lines.push(line)
  }

  get text(): string {
    return this.lines.join('\n')
  }
}

/** A web socket that the test drives by hand. */
export class FakeSocket implements SocketLike {
  sent: string[] = []
  closed = false
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: ((event: { code?: number }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null

  constructor(readonly url: string) {}

  send(text: string): void {
    this.sent.push(text)
  }

  close(): void {
    this.closed = true
  }

  open(): void {
    this.onopen?.()
  }

  /** The server sends an event, wrapped like SuperJSON wraps it. */
  receive(event: { type: string, data: unknown }, wrapped = true): void {
    this.onmessage?.({ data: JSON.stringify(wrapped ? { json: event } : event) })
  }

  receiveText(text: unknown): void {
    this.onmessage?.({ data: text })
  }

  drop(): void {
    this.onclose?.({ code: 1006 })
  }

  /** The events that the client sent, decoded. */
  get uplink(): Array<{ type: string, data: Record<string, unknown>, metadata: Record<string, unknown> }> {
    return this.sent.map(text => (JSON.parse(text) as { json: never }).json)
  }
}

/** Connects to a socket, writes the text, and returns the lines that come back, until there are `expected` of them. */
export function talk(path: string, text: string | Buffer, expected: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const socket = connect(path)
    let received = ''
    const timer = setTimeout(() => finish(), 2000)
    const finish = () => {
      clearTimeout(timer)
      socket.destroy()
      resolve(received.split('\n').filter(line => line !== ''))
    }
    socket.on('connect', () => socket.write(text))
    socket.on('data', (chunk) => {
      received += chunk.toString('utf8')
      if (received.split('\n').filter(line => line !== '').length >= expected)
        finish()
    })
    socket.on('error', reject)
  })
}

export const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

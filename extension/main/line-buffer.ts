export type LineEvent
  = | { kind: 'line', text: string }
    /** A line was longer than the limit. It was dropped and nothing of it is kept. */
    | { kind: 'overflow' }

/**
 * Splits a byte stream into lines, and never holds more than `maxBytes` of one line.
 *
 * A line over the limit is dropped up to its next newline, and the reader gets one
 * `overflow` event for it. The bytes of the line are not kept while they arrive, so a
 * peer cannot make the main process hold a large buffer. The limit counts the bytes of
 * the line without its newline.
 */
export class LineBuffer {
  private chunks: Buffer[] = []
  private size = 0
  private discarding = false

  constructor(private readonly maxBytes: number, private readonly keepEmpty = false) {}

  push(chunk: Buffer): LineEvent[] {
    const events: LineEvent[] = []
    let start = 0
    while (start < chunk.length) {
      const newline = chunk.indexOf(0x0A, start)
      const end = newline === -1 ? chunk.length : newline
      this.take(chunk.subarray(start, end))
      if (newline === -1)
        break
      this.finishLine(events)
      start = newline + 1
    }
    return events
  }

  /** Call when the stream ends. A last line without a newline still counts. */
  end(): LineEvent[] {
    const events: LineEvent[] = []
    if (this.discarding || this.size > 0)
      this.finishLine(events)
    return events
  }

  private take(segment: Buffer): void {
    if (this.discarding || segment.length === 0)
      return
    if (this.size + segment.length > this.maxBytes) {
      this.discarding = true
      this.chunks = []
      this.size = 0
      return
    }
    // Copy: the stream may reuse the memory of a chunk.
    this.chunks.push(Buffer.from(segment))
    this.size += segment.length
  }

  private finishLine(events: LineEvent[]): void {
    if (this.discarding) {
      events.push({ kind: 'overflow' })
    }
    else {
      const text = Buffer.concat(this.chunks).toString('utf8').replace(/\r$/, '')
      if (text.length > 0 || this.keepEmpty)
        events.push({ kind: 'line', text })
    }
    this.chunks = []
    this.size = 0
    this.discarding = false
  }
}

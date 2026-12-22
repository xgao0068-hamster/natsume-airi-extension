import { describe, expect, it } from 'vitest'

import { LineBuffer } from './line-buffer'

const bytes = (text: string) => Buffer.from(text, 'utf8')

describe('line buffer', () => {
  it('splits lines, also when a line comes in pieces', () => {
    const buffer = new LineBuffer(100)
    expect(buffer.push(bytes('one\ntw'))).toEqual([{ kind: 'line', text: 'one' }])
    expect(buffer.push(bytes('o\nthree\n'))).toEqual([{ kind: 'line', text: 'two' }, { kind: 'line', text: 'three' }])
  })

  it('removes a carriage return and skips an empty line', () => {
    const buffer = new LineBuffer(100)
    expect(buffer.push(bytes('a\r\n\n\nb\n'))).toEqual([{ kind: 'line', text: 'a' }, { kind: 'line', text: 'b' }])
  })

  it('accepts a line of exactly the limit and drops one byte more', () => {
    const buffer = new LineBuffer(10)
    expect(buffer.push(bytes(`${'a'.repeat(10)}\n`))).toEqual([{ kind: 'line', text: 'a'.repeat(10) }])
    expect(buffer.push(bytes(`${'a'.repeat(11)}\n`))).toEqual([{ kind: 'overflow' }])
  })

  it('drops a long line up to its newline, even when it comes in many chunks, and goes on with the next line', () => {
    const buffer = new LineBuffer(10)
    const events = [
      ...buffer.push(bytes('a'.repeat(8))),
      ...buffer.push(bytes('b'.repeat(8))),
      ...buffer.push(bytes('c'.repeat(8))),
      ...buffer.push(bytes('\nok\n')),
    ]
    expect(events).toEqual([{ kind: 'overflow' }, { kind: 'line', text: 'ok' }])
  })

  it('counts bytes and not characters', () => {
    const buffer = new LineBuffer(10)
    // Four characters of three bytes each: 12 bytes.
    expect(buffer.push(bytes('あいうえ\n'))).toEqual([{ kind: 'overflow' }])
    expect(buffer.push(bytes('あいう\n'))).toEqual([{ kind: 'line', text: 'あいう' }])
  })

  it('does not keep the bytes of a line that is over the limit', () => {
    const buffer = new LineBuffer(10)
    buffer.push(bytes('x'.repeat(1_000_000)))
    const held = (buffer as unknown as { size: number, chunks: Buffer[] })
    expect(held.size).toBe(0)
    expect(held.chunks).toHaveLength(0)
  })

  it('reads a last line without a newline when the stream ends', () => {
    const buffer = new LineBuffer(10)
    buffer.push(bytes('last'))
    expect(buffer.end()).toEqual([{ kind: 'line', text: 'last' }])
    expect(buffer.end()).toEqual([])
    buffer.push(bytes('y'.repeat(20)))
    expect(buffer.end()).toEqual([{ kind: 'overflow' }])
  })
})

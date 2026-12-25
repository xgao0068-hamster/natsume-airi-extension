/** The cases of `soniox_ws_spec.py` against a server on this machine, and the frames of the WebSocket. */
import type { Duplex } from 'node:stream'
import type { LiveLine } from './soniox'

import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { afterEach, describe, expect, it } from 'vitest'

import { FakeTime } from '../../watch/test-support'
import { sonioxConfig, sonioxLive, sonioxWhole } from './soniox'
import { fakeSockets, settle } from './test-support'
import { createFrameReader, frame, openWebSocket } from './websocket'

const TOKENS = [
  { text: '开', is_final: true },
  { text: '护', is_final: true },
  { text: '。', is_final: true },
  { text: '<fin>', is_final: true },
]

const stops: (() => Promise<unknown>)[] = []
afterEach(async () => {
  await Promise.all(stops.splice(0).map(stop => stop()))
})

/** A Soniox that answers when the empty text says that the sound is over. */
async function fakeSoniox({ refuse = false } = {}) {
  const seen: { key?: string, config?: Record<string, unknown>, bytes: number } = { bytes: 0 }
  const sockets: Duplex[] = []
  const server = createServer()
  server.on('upgrade', (request, socket: Duplex) => {
    sockets.push(socket)
    socket.on('error', () => {})
    seen.key = request.headers.authorization
    if (refuse) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const read = createFrameReader()
    socket.on('data', (chunk: Buffer) => {
      for (const { op, data } of read(chunk)) {
        if (op === 1 && !seen.config) {
          seen.config = JSON.parse(data.toString('utf8')) as Record<string, unknown>
        }
        else if (op === 2) {
          seen.bytes += data.length
        }
        else if (op === 1 && data.length === 0) {
          const body = Buffer.from(JSON.stringify({ tokens: TOKENS, finished: true }))
          socket.write(Buffer.concat([Buffer.from([0x81, 126, body.length >> 8, body.length & 0xFF]), body]))
        }
        else if (op === 8) {
          socket.end()
        }
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  stops.push(() => {
    for (const socket of sockets)
      socket.destroy()
    return new Promise(resolve => server.close(resolve))
  })
  const { port } = server.address() as { port: number }
  return { url: `ws://127.0.0.1:${port}/transcribe-websocket`, seen }
}

const config = sonioxConfig('m', { call: false, wakeWords: [] })

describe('Soniox', () => {
  it('sends one recording and returns its text, with the key in the header only', async () => {
    const { url, seen } = await fakeSoniox()
    const call = sonioxWhole({ open: openWebSocket, time: new FakeTime() }, { url, key: 'testkey', config, pcm: Buffer.alloc(3200), seconds: 10 })
    expect((await call.result).text).toBe('开护。')
    expect(seen.key).toBe('Bearer testkey')
    expect(seen.bytes).toBe(3200)
    expect(seen.config).not.toHaveProperty('words')
    expect(JSON.stringify(seen.config)).not.toContain('testkey')
  })

  it('follows a recording and returns its text after the end', async () => {
    const { url, seen } = await fakeSoniox()
    const lines: LiveLine[] = []
    let sound = Buffer.alloc(3200)
    let finished = (): void => {}
    const over = new Promise<void>((resolve) => { finished = resolve })
    const session = sonioxLive(
      { open: openWebSocket, time: new FakeTime() },
      { url, key: 'testkey', config, tail: () => { const next = sound; sound = Buffer.alloc(0); return next } },
      (line) => {
        lines.push(line)
        if (line.type === 'ready')
          session.end()
        if (line.type === 'text' || line.type === 'error')
          finished()
      },
    )
    await over
    expect(lines.at(-1)).toEqual({ type: 'text', text: '开护。' })
    expect(seen.bytes).toBe(3200)
    expect(seen.config).not.toHaveProperty('words')
  })

  it('says that the handshake was refused', async () => {
    const { url } = await fakeSoniox({ refuse: true })
    const call = sonioxWhole({ open: openWebSocket, time: new FakeTime() }, { url, key: 'bad', config, pcm: Buffer.alloc(2), seconds: 10 })
    expect(await call.result).toMatchObject({ error: 'soniox', detail: '401 handshake' })
  })

  it('sends the wake words as terms for a name call only', () => {
    expect(sonioxConfig('m', { call: false, wakeWords: ['夏目'] })).toMatchObject({ context: { terms: [] } })
    expect(sonioxConfig('m', { call: true, wakeWords: ['夏目'] })).toMatchObject({ context: { terms: ['夏目'] }, enable_endpoint_detection: true })
  })

  it('reports the words as they come, and the end of a sentence', async () => {
    const { sockets, open } = fakeSockets()
    const lines: LiveLine[] = []
    sonioxLive({ open, time: new FakeTime() }, { url: 'ws://fake', key: 'k', config, tail: () => Buffer.alloc(0) }, line => void lines.push(line))
    await settle()
    const say = (tokens: object[]): void => sockets[0]!.events.message(JSON.stringify({ tokens }))
    say([{ text: ' 打开', is_final: false }])
    say([{ text: ' 打开', is_final: true }, { text: '<end>', is_final: true }])
    expect(lines.slice(1)).toEqual([
      { type: 'partial', final: '', pending: '打开' },
      { type: 'partial', final: '打开', pending: '' },
      { type: 'endpoint', final: '打开' },
    ])
  })
})

describe('the frames of the WebSocket', () => {
  it.each([10, 200, 70000])('reads back a masked frame of %i bytes that comes in pieces', (size) => {
    const payload = Buffer.alloc(size, 7)
    const bytes = frame(2, payload)
    const read = createFrameReader()
    expect(read(bytes.subarray(0, 3))).toEqual([])
    expect(read(bytes.subarray(3))).toEqual([{ op: 2, data: payload }])
  })

  it('joins the pieces of a message around a control frame', () => {
    const read = createFrameReader()
    const messages = read(Buffer.from([0x01, 1, 0x61, 0x89, 0, 0x80, 1, 0x62]))
    expect(messages).toEqual([{ op: 9, data: Buffer.alloc(0) }, { op: 1, data: Buffer.from('ab') }])
  })
})

/**
 * A WebSocket client with its own handshake, because the key of Soniox must be in a header and the standard
 * `WebSocket` takes no headers.
 */
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import type { OpenSocket, SocketEvents, SonioxSocket } from './soniox'

import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

import { SocketRefused } from './soniox'

const TEXT = 0x1
const BINARY = 0x2
const CLOSE = 0x8
const PING = 0x9
const PONG = 0xA
const ACCEPT_SALT = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const HANDSHAKE_MILLISECONDS = 10_000

/** A frame of the client: final, and masked. */
export function frame(op: number, payload: Buffer = Buffer.alloc(0), mask: Buffer = randomBytes(4)): Buffer {
  const size = payload.length
  const head = size < 126
    ? Buffer.from([0x80 | op, 0x80 | size])
    : size < 65536
      ? Buffer.from([0x80 | op, 0x80 | 126, size >> 8, size & 0xFF])
      : Buffer.concat([Buffer.from([0x80 | op, 0x80 | 127]), bigLength(size)])
  const body = Buffer.from(payload)
  for (let index = 0; index < body.length; index++)
    body[index]! ^= mask[index % 4]!
  return Buffer.concat([head, mask, body])
}

function bigLength(size: number): Buffer {
  const out = Buffer.alloc(8)
  out.writeBigUInt64BE(BigInt(size))
  return out
}

export interface Message {
  op: number
  data: Buffer
}

/** Cuts complete messages out of the bytes that came. Control frames can come between the pieces of a message. */
export function createFrameReader(): (chunk: Buffer) => Message[] {
  let buffer = Buffer.alloc(0)
  let pieces: Buffer[] = []
  let kind = 0
  return (chunk) => {
    buffer = Buffer.concat([buffer, chunk])
    const messages: Message[] = []
    for (;;) {
      if (buffer.length < 2)
        break
      const op = buffer[0]! & 0x0F
      const fin = (buffer[0]! & 0x80) !== 0
      const masked = (buffer[1]! & 0x80) !== 0
      let size = buffer[1]! & 0x7F
      let at = 2
      if (size === 126) {
        if (buffer.length < 4)
          break
        size = buffer.readUInt16BE(2)
        at = 4
      }
      else if (size === 127) {
        if (buffer.length < 10)
          break
        size = Number(buffer.readBigUInt64BE(2))
        at = 10
      }
      const mask = masked ? buffer.subarray(at, at + 4) : undefined
      if (masked)
        at += 4
      if (buffer.length < at + size)
        break
      const data = Buffer.from(buffer.subarray(at, at + size))
      if (mask) {
        for (let index = 0; index < data.length; index++)
          data[index]! ^= mask[index % 4]!
      }
      buffer = buffer.subarray(at + size)
      if (op >= CLOSE) {
        messages.push({ op, data })
        continue
      }
      if (op !== 0) {
        kind = op
        pieces = []
      }
      pieces.push(data)
      if (fin) {
        messages.push({ op: kind, data: Buffer.concat(pieces) })
        pieces = []
      }
    }
    return messages
  }
}

function connect(socket: Duplex, head: Buffer, events: SocketEvents): SonioxSocket {
  const read = createFrameReader()
  let over = false
  const closed = (error?: Error): void => {
    if (over)
      return
    over = true
    socket.destroy()
    events.closed(error)
  }
  const receive = (chunk: Buffer): void => {
    for (const { op, data } of read(chunk)) {
      if (over)
        return
      if (op === TEXT)
        events.message(data.toString('utf8'))
      else if (op === PING)
        socket.write(frame(PONG, data))
      else if (op === CLOSE)
        closed()
    }
  }
  socket.on('data', receive)
  socket.on('error', error => closed(error))
  socket.on('close', () => closed(new Error('connection lost')))
  if (head.length > 0)
    queueMicrotask(() => receive(head))
  const send = (op: number, data: Buffer): void => {
    if (!over)
      socket.write(frame(op, data))
  }
  return {
    sendText: text => send(TEXT, Buffer.from(text, 'utf8')),
    sendBinary: data => send(BINARY, data),
    close() {
      if (over)
        return
      over = true
      socket.end(frame(CLOSE, Buffer.from([0x03, 0xE8])))
    },
  }
}

export const openWebSocket: OpenSocket = (url, headers, events) => new Promise((resolve, reject) => {
  const target = new URL(url)
  const secure = target.protocol === 'wss:'
  target.protocol = secure ? 'https:' : 'http:'
  const key = randomBytes(16).toString('base64')
  const request = (secure ? httpsRequest : httpRequest)(target, {
    headers: { ...headers, 'Connection': 'Upgrade', 'Upgrade': 'websocket', 'Sec-WebSocket-Key': key, 'Sec-WebSocket-Version': '13' },
    timeout: HANDSHAKE_MILLISECONDS,
  })
  request.on('upgrade', (response: IncomingMessage, socket: Duplex, head: Buffer) => {
    const expected = createHash('sha1').update(key + ACCEPT_SALT).digest('base64')
    if (response.headers['sec-websocket-accept'] !== expected) {
      socket.destroy()
      reject(new Error('bad handshake'))
      return
    }
    request.setTimeout(0)
    ;(socket as Duplex & { setTimeout?: (milliseconds: number) => void }).setTimeout?.(0)
    resolve(connect(socket, head, events))
  })
  request.on('response', (response) => {
    response.resume()
    reject(new SocketRefused(response.statusCode ?? 0))
  })
  request.on('timeout', () => request.destroy(new Error('timeout')))
  request.on('error', reject)
  request.end()
})

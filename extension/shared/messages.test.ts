import { describe, expect, it } from 'vitest'

import {
  bodyInboundChannel,
  bodyOutboundChannel,
  controlChannel,
  LIMITS,
  stageInboundChannel,
  stageOutboundChannel,
} from './index'

describe('message channels', () => {
  it('reads a valid message of every channel, as text and as a value', () => {
    const cases = [
      [stageInboundChannel, { v: 1, type: 'bubble.show', text: 'hello', ttlMs: 3000 }],
      [stageInboundChannel, { v: 1, type: 'expression.set', name: 'smile' }],
      [stageInboundChannel, { v: 1, type: 'expression.set', name: 'pout', holdMs: 2000, symbols: false }],
      [stageInboundChannel, { v: 1, type: 'visibility.set', visible: false }],
      [stageInboundChannel, { v: 1, type: 'motion.set', state: 'air', vx: 120, vy: -300 }],
      [stageInboundChannel, { v: 1, type: 'motion.set', state: 'landing' }],
      [stageInboundChannel, { v: 1, type: 'motion.set', state: 'held', vx: -300, vy: 40 }],
      [stageInboundChannel, { v: 1, type: 'motion.set', state: 'sitting', board: true }],
      [stageInboundChannel, { v: 1, type: 'motion.set', state: 'air', vx: 0, vy: 0, calm: true }],
      [stageInboundChannel, { v: 1, type: 'motion.set', state: 'air', vx: 900, vy: 0, eta: 0.4 }],
      [stageInboundChannel, { v: 1, type: 'motion.jolt', vx: 900, vy: -200 }],
      [stageInboundChannel, { v: 1, type: 'symbol.show', name: 'dust' }],
      [stageInboundChannel, { v: 1, type: 'seat.hint', state: 'sure', x1: 400, x2: 600, y: 500 }],
      [stageInboundChannel, { v: 1, type: 'seat.hint', state: 'off' }],
      [stageOutboundChannel, { v: 1, type: 'stage.ready' }],
      [stageOutboundChannel, { v: 1, type: 'stage.figure', rect: { x: 40, y: 60, width: 120, height: 238 } }],
      [stageOutboundChannel, { v: 1, type: 'stage.figure', rect: { x: 40, y: 60, width: 120, height: 238 }, sit: { seatY: 200, bottom: 280 }, grip: { x: 100, y: 150 } }],
      [stageOutboundChannel, { v: 1, type: 'hit.region', rects: [{ x: 0, y: 0, width: 10, height: 20 }] }],
      [stageOutboundChannel, { v: 1, type: 'drag', phase: 'move', x: 1.5, y: -2 }],
      [bodyInboundChannel, { v: 1, type: 'body.configure', tickHz: 5 }],
      [bodyInboundChannel, { v: 1, type: 'body.release', vx: 120.5, vy: -40 }],
      [bodyInboundChannel, { v: 1, type: 'body.release', vx: 1, vy: 2, windowX: 10, windowY: 20 }],
      [bodyInboundChannel, { v: 1, type: 'body.grab', x: 5, y: 6, windowX: 1, windowY: 2 }],
      [bodyInboundChannel, {
        v: 1,
        type: 'body.world',
        workArea: { x: 0, y: 25, width: 1440, height: 875 },
        windowWidth: 360,
        windowHeight: 520,
        windowX: 1000,
        windowY: 380,
        figure: { x: 40, y: 90, width: 280, height: 428 },
        ownWindowId: 91,
      }],
      [bodyInboundChannel, { v: 1, type: 'body.home' }],
      [bodyInboundChannel, { v: 1, type: 'body.home', windowX: 12 }],
      [bodyInboundChannel, { v: 1, type: 'body.game', on: true }],
      [bodyOutboundChannel, { v: 1, type: 'body.heartbeat', seq: 0 }],
      [bodyOutboundChannel, {
        v: 1,
        type: 'body.frame',
        seq: 7,
        x: 100,
        y: 200,
        standingOn: { kind: 'window', windowId: 4021 },
        events: ['landed'],
      }],
      [bodyOutboundChannel, {
        v: 1,
        type: 'body.frame',
        seq: 8,
        x: 1,
        y: 2,
        standingOn: { kind: 'air' },
        vx: -20,
        vy: 900,
        events: ['left-window', 'say-close', 'say-shake'],
      }],
      [controlChannel, { v: 1, type: 'say', text: 'hello' }],
      [controlChannel, { v: 1, type: 'quiet', on: true, reason: 'meeting' }],
    ] as const
    for (const [channel, message] of cases) {
      const fromValue = channel.parse(message)
      expect(fromValue, `${channel.name} ${message.type} value`).toEqual({ ok: true, value: message })
      const fromText = channel.parse(JSON.stringify(message))
      expect(fromText, `${channel.name} ${message.type} text`).toEqual({ ok: true, value: message })
    }
  })

  it('rejects a type that the channel does not have, and a wrong protocol version', () => {
    expect(stageInboundChannel.parse({ v: 1, type: 'body.stop' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(controlChannel.parse({ v: 2, type: 'show' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(controlChannel.parse({ type: 'show' })).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('rejects a field that the message does not list, so a window title cannot ride along', () => {
    const frame = {
      v: 1,
      type: 'body.frame',
      seq: 1,
      x: 0,
      y: 0,
      standingOn: { kind: 'window', windowId: 12 },
      events: [],
    }
    expect(bodyOutboundChannel.parse(frame)).toMatchObject({ ok: true })
    expect(bodyOutboundChannel.parse({ ...frame, title: 'a window title' })).toMatchObject({ ok: false, reason: 'invalid' })
    expect(bodyOutboundChannel.parse({ ...frame, standingOn: { kind: 'window', windowId: 12, appName: 'x' } }))
      .toMatchObject({ ok: false, reason: 'invalid' })
    expect(controlChannel.parse({ v: 1, type: 'say', text: 'hi', clipboard: 'x' })).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('rejects a control line over 16 KB before it parses it', () => {
    expect(LIMITS.controlLineBytes).toBe(16 * 1024)
    // Not JSON on purpose: a too-large line must be refused before JSON.parse runs.
    const result = controlChannel.parse('x'.repeat(LIMITS.controlLineBytes + 1))
    expect(result).toMatchObject({ ok: false, reason: 'too-large' })
    expect(controlChannel.parse('x'.repeat(100))).toMatchObject({ ok: false, reason: 'bad-json' })
  })

  it('counts bytes, not characters, for the size limit', () => {
    // 6000 characters of 3 bytes each is 18000 bytes: over 16 KB although under 16384 characters.
    const line = `"${'あ'.repeat(6000)}"`
    expect(controlChannel.parse(line)).toMatchObject({ ok: false, reason: 'too-large' })
  })

  it('limits text to 2000 characters', () => {
    const say = (text: string) => ({ v: 1, type: 'say', text })
    expect(controlChannel.parse(say('a'.repeat(LIMITS.textChars)))).toMatchObject({ ok: true })
    expect(controlChannel.parse(say('a'.repeat(LIMITS.textChars + 1)))).toMatchObject({ ok: false, reason: 'invalid' })
    const bubble = { v: 1, type: 'bubble.show', text: 'a'.repeat(LIMITS.textChars + 1) }
    expect(stageInboundChannel.parse(bubble)).toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('limits the number of items before it checks them', () => {
    const rect = { x: 0, y: 0, width: 1, height: 1 }
    const regions = (count: number) => ({ v: 1, type: 'hit.region', rects: Array.from({ length: count }, () => rect) })
    expect(stageOutboundChannel.parse(regions(LIMITS.hitRects))).toMatchObject({ ok: true })
    expect(stageOutboundChannel.parse(regions(LIMITS.hitRects + 1))).toMatchObject({ ok: false, reason: 'invalid' })
    const frame = (events: string[]) => ({
      v: 1,
      type: 'body.frame',
      seq: 1,
      x: 0,
      y: 0,
      standingOn: { kind: 'dock' },
      events,
    })
    expect(bodyOutboundChannel.parse(frame(Array.from({ length: LIMITS.frameEvents }, () => 'landed')))).toMatchObject({ ok: true })
    expect(bodyOutboundChannel.parse(frame(Array.from({ length: LIMITS.frameEvents + 1 }, () => 'landed'))))
      .toMatchObject({ ok: false, reason: 'invalid' })
  })

  it('rejects numbers that are not finite or out of range', () => {
    expect(bodyInboundChannel.parse({ v: 1, type: 'body.grab', x: Number.NaN, y: 0 })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ v: 1, type: 'body.grab', x: Number.POSITIVE_INFINITY, y: 0 })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ v: 1, type: 'body.configure', tickHz: 61 })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ v: 1, type: 'body.configure', tickHz: 2.5 })).toMatchObject({ ok: false })
    expect(controlChannel.parse({ v: 1, type: 'size', scale: 0 })).toMatchObject({ ok: false })
  })

  it('checks the world and the figure: sizes, a window number, and no extra field', () => {
    const world = {
      v: 1,
      type: 'body.world',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
      windowWidth: 360,
      windowHeight: 520,
      windowX: 0,
      windowY: 0,
      figure: { x: 40, y: 90, width: 280, height: 428 },
    }
    expect(bodyInboundChannel.parse(world)).toMatchObject({ ok: true })
    expect(bodyInboundChannel.parse({ ...world, windowWidth: 0 })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ ...world, ownWindowId: 0 })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ ...world, ownWindowId: 1.5 })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ ...world, title: 'x' })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ ...world, figure: { ...world.figure, width: -1 } })).toMatchObject({ ok: false })
    expect(stageOutboundChannel.parse({ v: 1, type: 'stage.figure', rect: { x: 0, y: 0, width: 1, height: -1 } })).toMatchObject({ ok: false })
    expect(stageInboundChannel.parse({ v: 1, type: 'motion.set', state: 'flying' })).toMatchObject({ ok: false })
    expect(bodyOutboundChannel.parse({ v: 1, type: 'body.frame', seq: 1, x: 0, y: 0, standingOn: { kind: 'air' }, events: ['say-hello'] }))
      .toMatchObject({ ok: false })
  })

  it('checks the seat: the pose states, the line, the pointer of a held body, and the sit pose of the world', () => {
    expect(stageInboundChannel.parse({ v: 1, type: 'motion.set', state: 'sitting', board: 'yes' })).toMatchObject({ ok: false })
    expect(stageInboundChannel.parse({ v: 1, type: 'seat.hint', state: 'solid' })).toMatchObject({ ok: false })
    expect(stageInboundChannel.parse({ v: 1, type: 'seat.hint', state: 'hint', x1: Number.NaN, x2: 1, y: 1 })).toMatchObject({ ok: false })
    expect(stageInboundChannel.parse({ v: 1, type: 'seat.hint', state: 'hint', x1: 1, x2: 2, y: 3, title: 'x' })).toMatchObject({ ok: false })
    expect(stageOutboundChannel.parse({ v: 1, type: 'stage.figure', rect: { x: 0, y: 0, width: 1, height: 1 }, sit: { seatY: 1 } })).toMatchObject({ ok: false })
    expect(stageOutboundChannel.parse({ v: 1, type: 'stage.figure', rect: { x: 0, y: 0, width: 1, height: 1 }, grip: { x: 1, y: 2, z: 3 } })).toMatchObject({ ok: false })

    expect(bodyInboundChannel.parse({ v: 1, type: 'body.drag', x: 10, y: 20, windowX: 1, windowY: 2 })).toMatchObject({ ok: true })
    expect(bodyInboundChannel.parse({ v: 1, type: 'body.drag', x: 10, y: 20, windowX: 1 })).toMatchObject({ ok: false })
    expect(bodyInboundChannel.parse({ v: 1, type: 'body.drag', x: 10, y: 20, windowX: 1, windowY: 2, title: 'x' })).toMatchObject({ ok: false })
    const world = {
      v: 1,
      type: 'body.world',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
      windowWidth: 360,
      windowHeight: 520,
      windowX: 0,
      windowY: 0,
      figure: { x: 40, y: 90, width: 280, height: 428 },
      sit: { seatY: 390, bottom: 514 },
    }
    expect(bodyInboundChannel.parse(world)).toMatchObject({ ok: true })
    expect(bodyInboundChannel.parse({ ...world, sit: { seatY: 390 } })).toMatchObject({ ok: false })

    const frame = { v: 1, type: 'body.frame', seq: 1, x: 0, y: 0, standingOn: { kind: 'window', windowId: 4 }, events: ['landed'] }
    expect(bodyOutboundChannel.parse({ ...frame, sitting: { below: true } })).toMatchObject({ ok: true })
    expect(bodyOutboundChannel.parse({ ...frame, sitting: { below: 1 } })).toMatchObject({ ok: false })
    expect(bodyOutboundChannel.parse({ v: 1, type: 'body.hint', state: 'sure', x1: 1, x2: 2, y: 3 })).toMatchObject({ ok: true })
    expect(bodyOutboundChannel.parse({ v: 1, type: 'body.hint', state: 'off' })).toMatchObject({ ok: true })
    expect(bodyOutboundChannel.parse({ v: 1, type: 'body.hint', state: 'maybe' })).toMatchObject({ ok: false })
  })

  it('takes a hit on a body frame and on the pose, and nothing but its kind and velocity', () => {
    const impact = { kind: 'land', vx: -300, vy: 1600 }
    const frame = { v: 1, type: 'body.frame', seq: 1, x: 0, y: 0, standingOn: { kind: 'dock' }, events: ['landed'] }
    const motion = { v: 1, type: 'motion.set', state: 'landing' }
    for (const kind of ['land', 'wall', 'ceiling']) {
      expect(bodyOutboundChannel.parse({ ...frame, impact: { ...impact, kind } })).toMatchObject({ ok: true })
      expect(stageInboundChannel.parse({ ...motion, impact: { ...impact, kind } })).toMatchObject({ ok: true })
    }
    for (const bad of [{ ...impact, kind: 'kick' }, { ...impact, title: 'x' }, { ...impact, vy: Number.NaN }, { kind: 'land' }]) {
      expect(bodyOutboundChannel.parse({ ...frame, impact: bad })).toMatchObject({ ok: false })
      expect(stageInboundChannel.parse({ ...motion, impact: bad })).toMatchObject({ ok: false })
    }
  })

  it('takes the window size of a body frame only as two lengths with a limit', () => {
    const frame = { v: 1, type: 'body.frame', seq: 1, x: 0, y: 0, standingOn: { kind: 'dock' }, events: [] }
    for (const size of [{ width: 1, height: 1 }, { width: 1_000_000, height: 1_000_000 }])
      expect(bodyOutboundChannel.parse({ ...frame, size })).toMatchObject({ ok: true })
    for (const size of [{ width: 0, height: 520 }, { width: 640, height: -1 }, { width: 1_000_001, height: 520 }, { width: Number.NaN, height: 520 }, { width: '640', height: 520 }, { width: 640 }, { width: 640, height: 520, x: 1 }])
      expect(bodyOutboundChannel.parse({ ...frame, size })).toMatchObject({ ok: false })
  })

  it('takes the window size of a figure of the stage only as two lengths with a limit', () => {
    const figure = { v: 1, type: 'stage.figure', rect: { x: 0, y: 0, width: 1, height: 1 } }
    expect(stageOutboundChannel.parse({ ...figure, size: { width: 640, height: 520 } })).toMatchObject({ ok: true })
    for (const size of [{ width: 0, height: 520 }, { width: 640, height: 1_000_001 }, { width: 640 }, { width: 640, height: 520, x: 1 }])
      expect(stageOutboundChannel.parse({ ...figure, size })).toMatchObject({ ok: false })
  })

  it('does not put the value of a field into the failure detail', () => {
    const secret = 'PRIVATE-CHAT-TEXT'
    const result = controlChannel.parse({ v: 1, type: 'say', text: secret.repeat(200) })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.detail).not.toContain(secret)
      expect(result.detail).toContain('text')
    }
  })

  it('checks an outgoing message and returns its text', () => {
    const encoded = controlChannel.encode({ v: 1, type: 'hide' })
    expect(encoded).toEqual({ ok: true, value: '{"v":1,"type":"hide"}' })
    expect(controlChannel.encode({ v: 1, type: 'hide', extra: 1 })).toMatchObject({ ok: false, reason: 'invalid' })
  })
})

it('keeps the old pointer packets and strictly validates the added native fields and menu actions', () => {
  const point = { v: 1, phase: 'up', x: -30, y: 40, localX: 12, localY: 36, t: 22, double: false }
  const native = { ...point, type: 'pointer.native' }
  const body = { ...point, type: 'body.pointer', windowId: 15 }
  for (const [channel, packet] of [[stageInboundChannel, native], [bodyOutboundChannel, body]] as const) {
    expect(channel.parse(packet).ok).toBe(true)
    expect(channel.parse({ ...packet, button: 'right', doubleClickMs: 622 }).ok).toBe(true)
    expect(channel.parse({ ...packet, button: 'middle' }).ok).toBe(false)
    expect(channel.parse({ ...packet, doubleClickMs: 0 }).ok).toBe(false)
    expect(channel.parse({ ...packet, title: 'example' }).ok).toBe(false)
  }
  const result = { v: 1, type: 'body.menu-result', windowId: 15, request: 1 }
  expect(bodyOutboundChannel.parse(result).ok).toBe(true)
  expect(bodyOutboundChannel.parse({ ...result, action: { type: 'size', scale: 1.25 } }).ok).toBe(true)
  expect(bodyOutboundChannel.parse({ ...result, action: { type: 'size', scale: 1.3 } }).ok).toBe(false)
  expect(bodyOutboundChannel.parse({ ...result, action: { type: 'quiet', reason: 'meeting' } }).ok).toBe(false)
})

describe('messages of a trip of her own', () => {
  it('reads the order, the answers, the questions, and the two menu rows', () => {
    const rect = { x: 0, y: 25, width: 1440, height: 875 }
    const go = { v: 1, type: 'body.go', id: 3, area: rect, x: 600, on: 'window', pose: 'sit', pointer: { x: 1, y: 2 } }
    const cases = [
      [bodyInboundChannel, go],
      [bodyInboundChannel, { v: 1, type: 'body.go-stop', id: 3 }],
      [bodyInboundChannel, { v: 1, type: 'body.menu-open', windowId: 4, request: 1, x: 0, y: 0, scale: 1, quiet: false, stay: true }],
      [bodyOutboundChannel, { v: 1, type: 'body.trip', id: 3, phase: 'crouch', look: { x: 1, y: 2 }, landing: rect }],
      [bodyOutboundChannel, { v: 1, type: 'body.trip', id: 3, phase: 'failed', reason: 'front-window' }],
      [bodyOutboundChannel, { v: 1, type: 'body.in-the-way' }],
      [bodyOutboundChannel, { v: 1, type: 'body.seen', seen: false }],
      [bodyOutboundChannel, { v: 1, type: 'body.menu-result', request: 1, windowId: 4, action: { type: 'stay' } }],
      [bodyOutboundChannel, { v: 1, type: 'body.menu-result', request: 1, windowId: 4, action: { type: 'forget' } }],
      [controlChannel, { v: 1, type: 'places' }],
      [controlChannel, { v: 1, type: 'roam' }],
    ] as const
    for (const [channel, message] of cases)
      expect(channel.parse(message), JSON.stringify(message)).toMatchObject({ ok: true })
    expect(bodyInboundChannel.parse({ ...go, title: 'a window' })).toMatchObject({ ok: false })
    expect(bodyOutboundChannel.parse({ v: 1, type: 'body.trip', id: 3, phase: 'failed', reason: 'something else' })).toMatchObject({ ok: false })
  })
})

describe('the facing command', () => {
  it('takes the range of `facing.set`, and nothing else', () => {
    for (const degrees of [-360, -90, 0, 45.5, 180, 360])
      expect(controlChannel.parse({ v: 1, type: 'facing', degrees }), String(degrees)).toMatchObject({ ok: true })
    for (const degrees of [-361, 361, '90', null, undefined])
      expect(controlChannel.parse({ v: 1, type: 'facing', degrees }), String(degrees)).toMatchObject({ ok: false })
    expect(controlChannel.parse({ v: 1, type: 'facing', degrees: 0, ms: 5 })).toMatchObject({ ok: false })
  })
})

describe('an action of the preview (PRO-1633)', () => {
  const play = { v: 1, type: 'action.play', name: 'nod', preview: true }

  it('takes the three speeds, and no other', () => {
    for (const rate of [0.25, 0.5, 1])
      expect(stageInboundChannel.parse({ ...play, rate }).ok, String(rate)).toBe(true)
    for (const rate of [0, 0.1, 2])
      expect(stageInboundChannel.parse({ ...play, rate }).ok, String(rate)).toBe(false)
  })
})

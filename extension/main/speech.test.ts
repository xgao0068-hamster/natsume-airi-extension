import type { VoiceEvent } from '../shared'
import type { VoiceInbound, VoiceOutbound } from '../voice/messages'
import type { MovedItem } from './moved'

import { describe, expect, it } from 'vitest'

import { parseVoiceSettings, Speech } from './speech'
import { FakeClock, flush, MemoryLogger } from './test-support'

async function setup(options: { moved?: MovedItem[], settings?: string } = {}) {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const children: Array<{ sent: VoiceInbound[], killed: boolean, say: (message: VoiceOutbound | { v: 1, type: 'voice.heartbeat' }) => void, exit: () => void }> = []
  const bubbles: Array<[string, number?]> = []
  const mouth: Array<number | 'stop'> = []
  const events: VoiceEvent[] = []
  const written: string[] = []
  const speech: Speech = new Speech({
    clock,
    logger,
    moved: new Set(options.moved ?? ['voice', 'app-open']),
    spawn: (handlers) => {
      const child = { sent: [] as VoiceInbound[], killed: false, say: handlers.onMessage, exit: () => handlers.onExit('1') }
      children.push(child)
      return { send: message => child.sent.push(message), kill: () => (child.killed = true) }
    },
    settings: {
      read: async () => {
        if (options.settings === undefined)
          throw new Error('missing')
        return options.settings
      },
      write: async text => void written.push(text),
    },
    // As the main layer does: every bubble is told to `bubbleChanged`.
    bubble: (text, ttlMs) => {
      speech.bubbleChanged()
      bubbles.push(ttlMs === undefined ? [text] : [text, ttlMs])
    },
    mouth: durationMs => mouth.push(durationMs),
    stopMouth: () => mouth.push('stop'),
    publish: event => events.push(event),
  })
  await speech.start()
  await flush()
  const beat = () => children.at(-1)?.say({ v: 1, type: 'voice.heartbeat' })
  beat()
  const said = () => children.at(-1)!.sent.filter(message => message.type === 'voice.say')
  const answer = (message: VoiceOutbound) => children.at(-1)!.say(message)
  return { speech, clock, logger, children, bubbles, mouth, events, written, said, answer, beat }
}

describe('what is taken over', () => {
  it('is nothing, and no process runs, without `voice`', async () => {
    for (const moved of [[], ['app-open']] as MovedItem[][]) {
      const s = await setup({ moved })
      expect(s.children).toHaveLength(0)
      expect(s.speech.taken()).toEqual([])
      expect(s.speech.wantsAppWatch).toBe(false)
    }
  })

  it('is only the voice with `voice`', async () => {
    const s = await setup({ moved: ['voice'] })
    s.speech.setAppWatch(true)
    expect(s.speech.taken()).toEqual(['voice'])
    expect(s.speech.wantsAppWatch).toBe(false)
  })

  it('has `app-open` only while the watch runs', async () => {
    const s = await setup()
    expect(s.speech.taken()).toEqual(['voice'])
    s.speech.setAppWatch(true)
    expect(s.speech.taken()).toEqual(['voice', 'app-open'])
  })

  it('is nothing after three failures of the voice process', async () => {
    const s = await setup()
    for (let i = 0; i < 3; i += 1) {
      s.children.at(-1)!.exit()
      s.clock.advance(500)
    }
    expect(s.children).toHaveLength(3)
    expect(s.speech.taken()).toEqual([])
    expect(s.logger.text).toContain('voice-disabled')
  })
})

describe('a line', () => {
  it('shows the bubble first, moves the mouth at the start of the sound, and keeps the bubble until its end', async () => {
    const s = await setup()
    s.speech.line('到点了', undefined, 7)
    expect(s.bubbles).toEqual([['到点了']])
    expect(s.mouth).toEqual([])
    const id = (s.said()[0] as { id: number }).id
    s.answer({ v: 1, type: 'voice.started', id, durationMs: 4000 })
    expect(s.mouth).toEqual([4000])
    expect(s.bubbles.at(-1)).toEqual(['到点了', 4800])
    s.answer({ v: 1, type: 'voice.ended', id })
    expect(s.mouth).toEqual([4000, 'stop'])
    expect(s.events).toEqual([{ event: 'speaking', id: 7, ms: 4000 }, { event: 'spoke', id: 7 }])
  })

  it('reports an interruption once and ignores late replies even after the next line starts', async () => {
    const s = await setup()
    s.speech.line('一', undefined, 7)
    const first = s.said()[0]!.id
    s.speech.interrupt()
    s.answer({ v: 1, type: 'voice.started', id: first, durationMs: 1000 })
    expect(s.bubbles).toEqual([['一']])
    expect(s.mouth).toEqual([])
    s.speech.line('二', undefined, 8)
    const second = s.said()[1]!.id
    s.answer({ v: 1, type: 'voice.started', id: second, durationMs: 2000 })
    s.answer({ v: 1, type: 'voice.ended', id: first })
    expect(s.mouth).toEqual([2000])
    s.speech.interrupt()
    s.speech.interrupt()
    s.answer({ v: 1, type: 'voice.ended', id: second })
    expect(s.mouth).toEqual([2000, 'stop'])
    expect(s.events).toEqual([{ event: 'silent', id: 7 }, { event: 'speaking', id: 8, ms: 2000 }, { event: 'spoke', id: 8 }])
  })

  it('does not bring its text back over a newer bubble', async () => {
    const s = await setup()
    s.speech.line('到点了', undefined, 1)
    s.speech.bubbleChanged()
    s.answer({ v: 1, type: 'voice.started', id: (s.said()[0] as { id: number }).id, durationMs: 1000 })
    expect(s.bubbles).toEqual([['到点了']])
  })

  it('tells that there is no sound, also when the process dies', async () => {
    const s = await setup()
    s.speech.line('一', undefined, 1)
    s.answer({ v: 1, type: 'voice.silent', id: (s.said()[0] as { id: number }).id })
    s.speech.line('二', undefined, 2)
    s.children[0]!.exit()
    expect(s.events).toEqual([{ event: 'silent', id: 1 }, { event: 'silent', id: 2 }])
  })

  it('never logs its text or the name of an application', async () => {
    const s = await setup()
    s.speech.setAppWatch(true)
    s.speech.line('台词-sentinel', undefined, 1)
    s.speech.opened('应用-sentinel')
    s.children[0]!.exit()
    expect(s.logger.text).not.toContain('sentinel')
  })
})

describe('an opened application', () => {
  it('is said as raycast-open.lua had it', async () => {
    const s = await setup()
    expect(s.speech.opened('Safari')).toBe(true)
    expect(s.said()).toMatchObject([{ text: '打开 Safari 了。' }])
  })

  it('is only a bubble while muted, listening, or in a meeting', async () => {
    for (const gate of ['muted', 'listening', 'meeting']) {
      const s = await setup()
      s.speech.command({ v: 1, type: 'voice-gate', muted: false, listening: false, meeting: false, [gate]: true })
      s.speech.opened('Safari')
      expect(s.said(), gate).toEqual([])
      expect(s.bubbles, gate).toEqual([['打开 Safari 了。']])
    }
  })

  it('is said again when the sender that listened is gone', async () => {
    const s = await setup()
    s.speech.command({ v: 1, type: 'voice-gate', muted: false, listening: true, meeting: true })
    s.speech.forgetSender()
    s.speech.opened('Safari')
    expect(s.said()).toHaveLength(1)
  })

  it('is left out for a moment after a voice command started', async () => {
    const s = await setup()
    s.speech.command({ v: 1, type: 'app-open-hold' })
    expect(s.speech.opened('Safari')).toBe(false)
    s.clock.advance(2000)
    s.beat()
    expect(s.speech.opened('Safari')).toBe(true)
  })
})

describe('the settings', () => {
  it('are kept, and go to the process again after a restart', async () => {
    const s = await setup({ settings: '{"muted":true,"engine":"sovits","vary":false,"timeoutS":12}' })
    expect(s.children[0]!.sent[0]).toEqual({ v: 1, type: 'voice.configure', engine: 'sovits', vary: false, timeoutS: 12 })
    s.speech.command({ v: 1, type: 'voice-config', engine: 'fish', vary: true, timeoutS: 8, sovitsRoot: '/home/user/natsume' })
    expect(JSON.parse(s.written.at(-1)!)).toEqual({ muted: true, engine: 'fish', vary: true, timeoutS: 8, sovitsRoot: '/home/user/natsume' })
    s.children[0]!.exit()
    s.clock.advance(500)
    expect(s.children[1]!.sent[0]).toMatchObject({ type: 'voice.configure', engine: 'fish', sovitsRoot: '/home/user/natsume' })
  })

  it('do not write down the switch "out loud" before somebody said it', async () => {
    const s = await setup()
    s.speech.command({ v: 1, type: 'voice-config', engine: 'sovits', vary: false, timeoutS: 8 })
    expect(JSON.parse(s.written.at(-1)!)).not.toHaveProperty('muted')
    expect(s.speech.mutedKnown).toBe(false)
    // The value of the sender, also when it is the default.
    s.speech.command({ v: 1, type: 'voice-gate', muted: false, listening: false, meeting: false })
    expect(s.speech.mutedKnown).toBe(true)
    expect(JSON.parse(s.written.at(-1)!)).toMatchObject({ muted: false })
  })

  it('take the defaults for a bad file', () => {
    for (const text of ['', 'null', '[]', '{"engine":"other","timeoutS":999,"muted":"yes"}'])
      expect(parseVoiceSettings(text), text).toEqual({ muted: false, engine: 'fish', vary: true, timeoutS: 8 })
  })
})

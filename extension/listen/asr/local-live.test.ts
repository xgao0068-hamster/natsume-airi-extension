/** The cutting into sentences and the local live recognition (`local_live.py`). */
import type { LiveLine } from './soniox'
import type { EngineId, Heard } from './types'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../../watch/test-support'
import { cleanText, localLive } from './local-live'
import { Segmenter } from './segmenter'
import { settle, speech } from './test-support'
import { encodeWav } from './wav'

function setup(engine: EngineId, answers: Heard[] = []) {
  const time = new FakeTime()
  const lines: LiveLine[] = []
  const lengths: number[] = []
  let sound: Buffer = Buffer.alloc(0)
  const session = localLive({
    time,
    engine,
    tail: () => {
      const next = sound
      sound = Buffer.alloc(0)
      return next
    },
    recognize: async (samples) => {
      lengths.push(samples.length)
      return answers.shift() ?? { text: '打开计算器。' }
    },
  }, { end: 0.6 }, line => void lines.push(line))

  async function hear(samples: Float32Array): Promise<void> {
    sound = encodeWav(samples).subarray(44)
    time.advance(0.05)
    await settle()
  }

  async function end(): Promise<void> {
    session.end()
    await settle()
  }

  return { time, lines, lengths, session, hear, end }
}

describe('cutting into sentences', () => {
  it('finds a sentence that a pause ends', () => {
    const ear = new Segmenter(0.6)
    ear.feed(speech())
    expect(ear.step()).toBe('ended')
    expect(ear.take()!.length).toBeGreaterThan(16000)
    expect(ear.step()).toBeUndefined()
  })

  it('takes a click for nothing', () => {
    const ear = new Segmenter(0.6)
    ear.feed(speech(0.5, 0.03, 1.5))
    ear.step()
    expect(ear.take()).toBeUndefined()
  })

  it('drops the marks of the model, and punctuation alone', () => {
    expect(cleanText('<|zh|><|NEUTRAL|>打开')).toBe('打开')
    expect(cleanText('。')).toBe('')
  })
})

describe('the local live recognition', () => {
  it('gives each sentence at its pause, and the text at the end', async () => {
    const { lines, hear, end } = setup('sensevoice')
    await hear(speech())
    expect(lines).toContainEqual(expect.objectContaining({ type: 'endpoint', final: '打开计算器。' }))
    await end()
    expect(lines.at(-1)).toEqual({ type: 'text', text: '打开计算器。' })
  })

  it('has Whisper take the whole recording once more, and keeps the pieces', async () => {
    const { lines, lengths, hear, end } = setup('whisper', [{ text: '打开' }, { text: '打开计算器。' }])
    await hear(speech())
    await end()
    expect(lengths).toHaveLength(2)
    expect(lines.at(-1)).toEqual({ type: 'text', text: '打开计算器。', parts: '打开' })
  })

  it('counts a loud piece without words for Whisper, not for SenseVoice', async () => {
    for (const [engine, ends] of [['whisper', 1], ['sensevoice', 0]] as const) {
      const { lines, hear } = setup(engine, [{ error: 'made_up' }])
      await hear(speech())
      expect(lines.filter(line => line.type === 'endpoint')).toHaveLength(ends)
    }
  })

  it('shows the words so far while you speak, with SenseVoice', async () => {
    const { lines, hear } = setup('sensevoice')
    await hear(speech(0.5, 1, 0))
    expect(lines).toContainEqual({ type: 'partial', final: '', pending: '打开计算器。' })
  })

  it('fails when the engine fails', async () => {
    const { lines, hear } = setup('whisper', [{ error: 'asr_error', detail: 'exit' }])
    await hear(speech())
    expect(lines.at(-1)).toEqual({ type: 'error', error: 'local', detail: 'asr_error exit' })
  })

  it('gives no line after it is cancelled', async () => {
    const { time, lines, session, hear } = setup('sensevoice')
    session.cancel()
    await hear(speech())
    expect(lines).toEqual([])
    expect(time.pending).toBe(0)
  })
})

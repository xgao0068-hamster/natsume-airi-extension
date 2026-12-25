/**
 * Listens along on this machine (`local_live.py`, `--live`). The engines take whole files only, so the
 * sentences are cut here and each is recognized by itself. It gives the same lines as Soniox.
 */
import type { Scheduler } from '../../watch/say'
import type { LiveLine, LiveSession } from './soniox'
import type { EngineId, Heard } from './types'

import { MAX_SEGMENT, Segmenter } from './segmenter'
import { SAMPLE_RATE, samplesOf } from './wav'

const TICK = 0.05
/** While someone speaks, how often the words so far are recognized. SenseVoice only. */
const PARTIAL = 0.4
/** After the end of the sound, how long the last result may take. */
const LAST_RESULT_SECONDS = 10

export interface LocalLiveDeps {
  time: Scheduler
  /** The new sound of the recording. */
  tail: () => Buffer
  /** One piece of sound to text, with the engine. */
  recognize: (samples: Float32Array) => Promise<Heard>
  engine: EngineId
}

export interface LocalLiveOptions {
  /** How long a pause ends a sentence, in seconds. */
  end: number
  maxSegment?: number
}

/** Without the marks of the model. Only punctuation (SenseVoice at a key click) is nothing. */
export function cleanText(text: string): string {
  const out = text.replace(/<\|[^|]*\|>/g, '').trim()
  return /[\p{L}\p{N}_]/u.test(out) ? out : ''
}

export function localLive({ time, tail, recognize, engine }: LocalLiveDeps, { end, maxSegment = MAX_SEGMENT }: LocalLiveOptions, emit: (line: LiveLine) => void): LiveSession {
  const ear = new Segmenter(end, maxSegment)
  const whisper = engine === 'whisper'
  let final = ''
  let shown: string | undefined
  let lastPartial = Number.NEGATIVE_INFINITY
  let ended = false
  let over = false
  let busy = false
  let stopTick = (): void => {}
  let stopLast = (): void => {}

  function close(): void {
    over = true
    stopTick()
    stopLast()
  }

  function send(line: LiveLine): void {
    if (!over)
      emit(line)
  }

  function show(pending: string): void {
    const now = JSON.stringify([final, pending])
    if (now !== shown) {
      shown = now
      send({ type: 'partial', final, pending })
    }
  }

  async function textOf(samples: Float32Array | undefined): Promise<string> {
    if (!samples)
      return ''
    const heard = await recognize(samples)
    if (heard.error === 'no_speech' || heard.error === 'made_up')
      return ''
    if (heard.error !== undefined)
      throw new Error(`${heard.error} ${heard.detail ?? ''}`.slice(0, 160))
    return cleanText(heard.text ?? '')
  }

  async function sentence(samples: Float32Array | undefined): Promise<string> {
    const text = await textOf(samples)
    if (text !== '')
      final += (final === '' || /^[\u4E00-\u9FFF\uFF0C\u3002]/.test(text) ? '' : ' ') + text
    show('')
    return text
  }

  async function finish(): Promise<void> {
    if (ear.step() !== undefined)
      await sentence(ear.take(true))
    // Whisper takes the whole recording once more: a short piece alone has no context and is often wrong.
    if (whisper && ear.length > SAMPLE_RATE / 2 && !over) {
      const whole = await textOf(ear.all())
      if (whole !== '' || final.trim() === '') {
        send({ type: 'text', text: whole, parts: final.trim() })
        return close()
      }
    }
    send({ type: 'text', text: final.trim() })
    close()
  }

  async function follow(): Promise<void> {
    const state = ear.step()
    if (state === 'ended') {
      const seconds = Math.round(ear.loud * 0.03 * 100) / 100
      const samples = ear.take()
      const text = await sentence(samples)
      // With Whisper a loud piece counts even without words: her name alone is often not recognized.
      if (text !== '' || (samples && whisper))
        send({ type: 'endpoint', final, seconds })
    }
    else if (state === 'speaking' && !whisper && ear.strong >= 2 && time.now() - lastPartial >= PARTIAL) {
      lastPartial = time.now()
      const current = ear.current()
      const pending = current && current.length > SAMPLE_RATE / 4 ? await textOf(current) : ''
      show(pending || '…')
    }
  }

  async function tick(): Promise<void> {
    if (over || busy)
      return
    busy = true
    stopTick()
    try {
      ear.feed(samplesOf(tail()))
      if (ended)
        return await finish()
      await follow()
    }
    catch (error) {
      send({ type: 'error', error: 'local', detail: error instanceof Error ? error.message : String(error) })
      return close()
    }
    finally {
      busy = false
    }
    if (!over)
      stopTick = time.after(ended ? 0 : TICK, () => void tick())
  }

  stopTick = time.after(TICK, () => void tick())

  return {
    end() {
      if (ended || over)
        return
      ended = true
      stopLast = time.after(LAST_RESULT_SECONDS, () => {
        send({ type: 'error', error: 'timeout' })
        close()
      })
      void tick()
    },
    cancel: close,
  }
}

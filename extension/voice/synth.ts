/**
 * Where the sound of a line comes from: the cache, Fish Audio, or the local GPT-SoVITS. It is the port of
 * the synthesis part of `voice.lua`, and the cache names are the same, so the old sounds are used again.
 *
 * - One sentence is synthesized one time at once. A second request waits for the first.
 * - Requests made ahead of time run at most `maxBackground` at once. The rest wait in a queue. A line that
 *   is to be spoken starts at once.
 * - When a line to be spoken waited for a request made ahead of time and that one failed, it asks one time
 *   more itself.
 */
import { createHash } from 'node:crypto'
import { join } from 'node:path'

import { hasSimplified } from './text'

export type Engine = 'fish' | 'sovits'

/** The values that name a sound in the cache. A change of one of them makes a new sound. */
export const FISH_VOICE = Object.freeze({
  url: 'https://api.fish.audio/v1/tts',
  model: 's2-pro',
  voice: 'bb5ff9037afe421b8ecf7e762792813f',
  temperature: 0.3,
  topP: 0.5,
  latency: 'normal',
  pauseMs: 60_000,
})

export const SOVITS_VOICE = Object.freeze({
  port: 9880,
  textLang: 'ja',
  ref: 'characters/natsume/voice/ref/nat305_012.wav',
  prompt: 'とはいえ、あんまりお客様を待たせると顧客満足度が落ちちゃうから',
  promptLang: 'ja',
  gpt: 'characters/natsume/voice/GPT_weights_v2ProPlus/natsume-v2pp-e15.ckpt',
  vits: 'characters/natsume/voice/SoVITS_weights_v2ProPlus/natsume-v2pp_e15_s5205.pth',
  timeoutMs: 60_000,
})

export function cachePath(cacheDir: string, engine: Engine, text: string): string {
  const id = engine === 'fish'
    ? ['fish', FISH_VOICE.voice, FISH_VOICE.model, FISH_VOICE.temperature, FISH_VOICE.topP].join('|')
    : ['sovits', SOVITS_VOICE.gpt, SOVITS_VOICE.vits, SOVITS_VOICE.ref, SOVITS_VOICE.textLang].join('|')
  return join(cacheDir, `${createHash('sha1').update(`${id}\n${text}`, 'utf8').digest('hex')}.wav`)
}

export interface SynthPorts {
  cacheDir: string
  /** Which voice is used first. `sovits` never asks Fish. */
  engine: () => Engine
  /** Whether a whole sound is at the path. */
  exists: (path: string) => Promise<boolean>
  /** Each one writes the sound to `out` and tells whether it did. */
  fish: (text: string, out: string) => Promise<boolean>
  sovits: (text: string, out: string) => Promise<boolean>
  maxBackground?: number
}

interface Job {
  done: Promise<string | undefined>
  started: boolean
  /** It was asked for ahead of time. */
  background: boolean
  start: (slot: boolean) => void
}

export class Synth {
  private readonly inflight = new Map<string, Job>()
  private readonly queue: Job[] = []
  private running = 0

  constructor(private readonly ports: SynthPorts) {}

  /** The path of the sound of a Japanese line, or `undefined` when there is none. */
  async get(text: string, urgent: boolean): Promise<string | undefined> {
    // The last gate before synthesis: a Chinese line is not sent.
    if (hasSimplified(text))
      return undefined
    const fish = cachePath(this.ports.cacheDir, 'fish', text)
    const sovits = cachePath(this.ports.cacheDir, 'sovits', text)
    const onlySovits = this.ports.engine() === 'sovits'
    const target = onlySovits ? sovits : fish
    if (await this.ports.exists(target))
      return target

    let job = this.inflight.get(target)
    if (!job) {
      job = this.create(text, target, fish, sovits, onlySovits, !urgent)
      if (!urgent && this.running >= (this.ports.maxBackground ?? 2))
        this.queue.push(job)
      else
        job.start(!urgent)
    }
    else if (urgent && !job.started) {
      job.start(false)
    }
    const path = await job.done
    if (path === undefined && urgent && job.background)
      return this.get(text, true)
    return path
  }

  private create(text: string, target: string, fish: string, sovits: string, onlySovits: boolean, background: boolean): Job {
    let finish: (path: string | undefined) => void = () => {}
    let slot = false
    const job: Job = {
      done: new Promise((resolve) => { finish = resolve }),
      started: false,
      background,
      start: (takesSlot) => {
        if (job.started)
          return
        job.started = true
        slot = takesSlot
        if (slot)
          this.running += 1
        void this.run(text, fish, sovits, onlySovits).catch(() => undefined).then((path) => {
          if (slot)
            this.running -= 1
          this.inflight.delete(target)
          finish(path)
          this.pump()
        })
      },
    }
    this.inflight.set(target, job)
    return job
  }

  private async run(text: string, fish: string, sovits: string, onlySovits: boolean): Promise<string | undefined> {
    if (!onlySovits) {
      if (await this.ports.fish(text, fish))
        return fish
      if (await this.ports.exists(fish))
        return fish
      if (await this.ports.exists(sovits))
        return sovits
    }
    return await this.ports.sovits(text, sovits) ? sovits : undefined
  }

  private pump(): void {
    while (this.running < (this.ports.maxBackground ?? 2)) {
      const job = this.queue.shift()
      if (!job)
        return
      if (!job.started)
        job.start(true)
    }
  }
}

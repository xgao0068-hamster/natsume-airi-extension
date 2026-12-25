/** The two local engines, each a native helper that runs while it is used (`docs/speech-helpers.md`). */
import type { Scheduler } from '../../watch/say'
import type { Spawn } from './process'
import type { Engine, Heard, RecognizeOptions } from './types'

import { ENGINE_MIB } from './config'
import { HelperError, LineHelper } from './helper'

/** Whether the model of an engine is there. Nothing means yes. */
export type ModelCheck = () => Promise<string | undefined>

/** The first start of Whisper after an install compiles its Metal shaders, which takes long. */
const READY_SECONDS = 90
const SENSEVOICE_SECONDS = 15
const WHISPER_SECONDS = 60

function heardFrom(value: Record<string, unknown>): Heard {
  const ms = typeof value.ms === 'number' ? value.ms : undefined
  if (typeof value.error === 'string')
    return { error: value.error, detail: typeof value.detail === 'string' ? value.detail : undefined, ms }
  return { text: typeof value.text === 'string' ? value.text : '', ms }
}

function reasonOf(error: unknown): string {
  return error instanceof HelperError ? error.reason : error instanceof Error ? error.message : String(error)
}

export interface SenseVoiceDeps {
  spawn: Spawn
  time: Scheduler
  /** `natsume-speech`. */
  program: string
  modelDir: () => string
  language: () => string
  check: ModelCheck
}

export function nativeSenseVoice({ spawn, time, program, modelDir, language, check }: SenseVoiceDeps): Engine {
  const helper = new LineHelper({
    spawn,
    time,
    command: program,
    args: () => ['--sensevoice', '--model', modelDir(), '--language', language()],
    // Without it the allocator keeps much more memory than the model uses.
    spawnOptions: { env: { MallocSpaceEfficient: '1' } },
    readySeconds: READY_SECONDS,
  })
  return {
    id: 'sensevoice',
    mib: ENGINE_MIB.sensevoice,
    get loaded() {
      return helper.running
    },
    missing: check,
    warm: () => helper.start(),
    async recognize(path) {
      try {
        return heardFrom(await helper.request({ path }, SENSEVOICE_SECONDS))
      }
      catch (error) {
        return { error: 'local_unavailable', detail: reasonOf(error) }
      }
    },
    unload: () => helper.close(),
  }
}

export interface WhisperDeps {
  spawn: Spawn
  time: Scheduler
  /** `natsume-whisper`. */
  program: string
  model: () => string
  check: ModelCheck
}

export function nativeWhisper({ spawn, time, program, model, check }: WhisperDeps): Engine {
  const helper = new LineHelper({
    spawn,
    time,
    command: program,
    args: () => ['--model', model()],
    readySeconds: READY_SECONDS,
  })
  return {
    id: 'whisper',
    mib: ENGINE_MIB.whisper,
    get loaded() {
      return helper.running
    },
    missing: check,
    warm: () => helper.start(),
    async recognize(path, { hint, retry }: RecognizeOptions = {}) {
      try {
        const heard = heardFrom(await helper.request({ path, hint, retry }, WHISPER_SECONDS))
        // The program could not decode: the other engine takes the sentence.
        return heard.error === 'model' || heard.error === 'arguments' ? { error: 'asr_error', detail: heard.error } : heard
      }
      catch (error) {
        return { error: 'asr_error', detail: reasonOf(error) }
      }
    },
    unload: () => helper.close(),
  }
}

/** Fake child processes, sockets, engines, and audio files for the tests of recognition. */
import type { RecognitionConfig } from './config'
import type { Child, SpawnOptions } from './process'
import type { AudioFiles, RecognizerDeps } from './recognizer'
import type { OpenSocket, SocketEvents } from './soniox'
import type { Engine, EngineId, Heard, RecognizeOptions } from './types'

import { FakeTime } from '../../watch/test-support'
import { DEFAULT_RECOGNITION_CONFIG } from './config'
import { createPool } from './pool'
import { createRecognizer } from './recognizer'
import { encodeWav, SAMPLE_RATE } from './wav'

/** Lets the promises and the events that are due run. */
export async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn++)
    await new Promise(resolve => setImmediate(resolve))
}

export class FakeChild implements Child {
  written: string[] = []
  killed = false
  /** The process ended; the callback of the exit may not have run yet. */
  gone = false
  private line: (line: string) => void = () => {}
  private exit: (code: number | null) => void = () => {}

  write(text: string): boolean {
    if (this.gone || this.killed)
      return false
    this.written.push(text)
    return true
  }

  onLine(callback: (line: string) => void): void {
    this.line = callback
  }

  onExit(callback: (code: number | null) => void): void {
    this.exit = callback
  }

  kill(): void {
    this.killed = true
  }

  say(value: Record<string, unknown>): void {
    this.line(JSON.stringify(value))
  }

  die(code = 1): void {
    this.gone = true
    this.exit(code)
  }

  get requests(): Record<string, unknown>[] {
    return this.written.map(text => JSON.parse(text) as Record<string, unknown>)
  }
}

export function fakeSpawn() {
  const children: FakeChild[] = []
  const calls: { command: string, args: string[], options?: SpawnOptions }[] = []
  return {
    children,
    calls,
    spawn(command: string, args: readonly string[], options?: SpawnOptions): Child {
      const child = new FakeChild()
      children.push(child)
      calls.push({ command, args: [...args], options })
      return child
    },
  }
}

export interface FakeSocket {
  url: string
  headers: Record<string, string>
  events: SocketEvents
  texts: string[]
  bytes: number
  closed: boolean
}

export function fakeSockets() {
  const sockets: FakeSocket[] = []
  /** While it is set, a handshake fails with it. */
  const fault: { refuse?: Error } = {}
  const open: OpenSocket = (url, headers, events) => {
    if (fault.refuse)
      return Promise.reject(fault.refuse)
    const socket: FakeSocket = { url, headers, events, texts: [], bytes: 0, closed: false }
    sockets.push(socket)
    return Promise.resolve({
      sendText: text => void socket.texts.push(text),
      sendBinary: data => void (socket.bytes += data.length),
      close: () => void (socket.closed = true),
    })
  }
  return { sockets, open, fault }
}

export interface FakeEngine extends Engine {
  calls: { path: string, options?: RecognizeOptions }[]
  answers: Heard[]
  why: string | undefined
}

export function fakeEngine(id: EngineId, mib = 100): FakeEngine {
  let loaded = false
  const engine: FakeEngine = {
    id,
    mib,
    calls: [],
    answers: [],
    why: undefined,
    get loaded() {
      return loaded
    },
    missing: async () => engine.why,
    async warm() {
      loaded = true
    },
    async recognize(path, options) {
      loaded = true
      engine.calls.push({ path, options })
      return engine.answers.shift() ?? { text: '合成识别' }
    },
    unload() {
      loaded = false
    },
  }
  return engine
}

export function memoryAudio() {
  const content = new Map<string, Buffer>()
  const files: AudioFiles = {
    readFrom: (path, offset) => content.get(path)?.subarray(offset),
    write: (path, data) => void content.set(path, data),
    remove: path => void content.delete(path),
  }
  return { content, files }
}

/** Silence, a tone as loud as speech, silence. In seconds. */
export function speech(before = 0.5, loud = 1, after = 1.5): Float32Array {
  const samples = new Float32Array(Math.round((before + loud + after) * SAMPLE_RATE))
  const from = Math.round(before * SAMPLE_RATE)
  const to = from + Math.round(loud * SAMPLE_RATE)
  for (let index = from; index < to; index++)
    samples[index] = 0.3 * Math.sin(index / 5)
  return samples
}

export const RECORDING = '/tmp/natsume/合成.wav'
/** The peak that the recorder reports for a recording with sound. */
export const PEAK = 2000 / 32768

export interface RigOptions {
  asr?: RecognitionConfig['asr']
  live?: boolean
  readPeak?: RecognizerDeps['readPeak']
}

/** The router with fakes. The key is given when the test calls `giveKey`. */
export function createRig({ asr = 'whisper', live = false, readPeak }: RigOptions = {}) {
  const time = new FakeTime()
  const config: RecognitionConfig = { ...DEFAULT_RECOGNITION_CONFIG, asr, live }
  const whisper = fakeEngine('whisper')
  const senseVoice = fakeEngine('sensevoice')
  const { sockets, open, fault } = fakeSockets()
  const { content, files } = memoryAudio()
  content.set(RECORDING, encodeWav(speech(0.1, 0.5, 0.1)))
  const logs: { event: string, fields?: Record<string, unknown> }[] = []
  const keys = { reads: 0, waiting: [] as ((key: string | undefined) => void)[] }
  const recognizer = createRecognizer({
    config: () => config,
    time,
    log: (event, fields) => void logs.push({ event, fields }),
    pool: createPool({ time }),
    whisper,
    senseVoice,
    openSocket: open,
    readKey: () => {
      keys.reads++
      return new Promise(resolve => keys.waiting.push(resolve))
    },
    files,
    wakeWords: () => ['夏目'],
    readPeak,
  })

  async function giveKey(key: string | undefined): Promise<void> {
    await settle()
    keys.waiting.shift()?.(key)
    await settle()
  }

  const results: { heard: Heard, engine: string }[] = []
  const done = (heard: Heard, engine: string): void => void results.push({ heard, engine })

  /** Lets the live recognition tick for this long. */
  async function run(seconds: number): Promise<void> {
    for (let passed = 0; passed < seconds; passed += 0.05) {
      time.advance(0.05)
      await settle()
    }
  }

  function switchTo(mode: RecognitionConfig['asr']): void {
    config.asr = mode
    recognizer.modeChanged()
  }

  return { time, config, whisper, senseVoice, sockets, fault, content, logs, keys, recognizer, giveKey, results, done, run, switchTo }
}

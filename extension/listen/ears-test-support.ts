/** A recorder, a recognizer, and files that only write down what was asked, around the real `createEars`. */
import type { RecorderEvents } from './mic'
import type { FinishOptions, LiveEvents, LiveSession, Transcript } from './recognition'
import type { VoiceprintFiles, VoiceprintPaths } from './voiceprint'
import type { WakeConfig } from './wake-config'

import { createEars } from './ears'
import { createRig } from './test-support'
import { DEFAULT_WAKE_CONFIG } from './wake-config'

export const WAKE_VOCABULARY = JSON.stringify({
  '应用': { Safari: [] },
  '唤醒词': ['夏目', '夏目同学'],
  '唤醒词念法': { '夏目': ['演示误读'] },
})

export const PATHS: VoiceprintPaths = {
  model: '/home/user/speaker/model.onnx',
  profile: '/home/user/support/声纹.json',
  recordings: '/home/user/speaker/录音',
}

/** Lets the promises that are ready run. */
export const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

export class FakeRecorder {
  sent: string[] = []
  stopped = false
  exited = false

  constructor(readonly args: string[], private readonly events: RecorderEvents) {}

  get running(): boolean {
    return !this.stopped && !this.exited
  }

  say(line: Record<string, unknown>): void {
    this.events.line(JSON.stringify(line))
  }

  exit(code = 1, startFailed = false): void {
    this.exited = true
    this.events.exit({ startFailed, code })
  }

  /** The value after an option. */
  option(name: string): string | undefined {
    const index = this.args.indexOf(name)
    return index < 0 ? undefined : this.args[index + 1]
  }
}

export class FakeLive implements LiveSession {
  state: LiveSession['state'] = 'live'
  localWhisper = false
  final = ''
  pending = ''
  segments = 0
  lastSegmentSeconds: number | undefined
  cancelled = false
  finished: { file: string, done: (result: Transcript) => void, peak?: number } | undefined

  constructor(readonly file: string, private readonly events: LiveEvents) {}

  say(final: string, pending = ''): void {
    this.final = final
    this.pending = pending
    this.events.text(final, pending)
  }

  /** One piece of a local engine ended. */
  piece(final: string, seconds: number): void {
    this.say(final)
    this.segments += 1
    this.lastSegmentSeconds = seconds
    this.events.endpoint?.(final)
  }

  fail(kind: string): void {
    this.events.fail?.(kind)
  }

  finish(file: string, done: (result: Transcript) => void, options?: FinishOptions): void {
    this.finished = { file, done, peak: options?.peak }
  }

  cancel(): void {
    this.cancelled = true
  }
}

export function fakeVoiceFiles(initial: Record<string, string> = {}) {
  const content = new Map(Object.entries(initial))
  const sizes = new Map<string, number>()
  const hashes = new Map<string, string>()
  const removed: string[] = []
  const files: VoiceprintFiles = {
    read: path => content.get(path),
    write: (path, text) => void content.set(path, text),
    rename: (from, to) => {
      const text = content.get(from)
      if (text !== undefined)
        content.set(to, text)
      content.delete(from)
      const size = sizes.get(from)
      if (size !== undefined)
        sizes.set(to, size)
      sizes.delete(from)
    },
    remove: (path) => {
      removed.push(path)
      content.delete(path)
      sizes.delete(path)
    },
    size: path => sizes.get(path) ?? content.get(path)?.length,
    sha256: path => hashes.get(path),
    mkdir: () => {},
  }
  return { files, content, sizes, hashes, removed }
}

export interface EarsOptions {
  config?: Partial<WakeConfig>
  words?: string[]
}

export function createEarsRig(options: EarsOptions = {}) {
  const rig = createRig(WAKE_VOCABULARY)
  const config: WakeConfig = { ...DEFAULT_WAKE_CONFIG, ...options.config }
  const recorders: FakeRecorder[] = []
  const lives: FakeLive[] = []
  const voiceFiles = fakeVoiceFiles()
  const banked: { file: string, text?: string, engine: string, error?: string }[] = []
  const removed: string[] = []
  const holds: number[] = []
  const volume = { uid: 'speaker', volume: 80, muted: false }
  const state = {
    speakingLeft: 0,
    speaking: false,
    keyDown: false,
    modelDir: '/home/user/kws/model' as string | undefined,
    words: options.words ?? ['夏目', 'natsume'],
    device: 'Built-in Microphone' as string | undefined,
    blocked: undefined as string | undefined,
    spawnFails: false,
    spawns: 0,
    embed: async (_model: string, files: readonly string[]): Promise<(number[] | null)[]> => files.map(() => [1, 0]),
    download: undefined as undefined | ((worked: boolean) => void),
  }

  const ears = createEars({
    time: rig.time,
    log: (event, fields = {}) => void rig.logs.push({ event, fields }),
    config: () => config,
    words: () => state.words,
    modelDir: () => state.modelDir,
    split: rig.split,
    hearer: rig.hearer,
    turn: rig.turn,
    recognizer: {
      ensure: () => {},
      recognize: () => {},
      live: (file, events) => {
        const live = new FakeLive(file, events)
        lives.push(live)
        return live
      },
    },
    bank: { take: (file, info) => void banked.push({ file, text: info.text, engine: info.engine, error: info.error }) },
    output: {
      read: () => ({ ...volume }),
      set: (next) => {
        volume.volume = next
        return true
      },
    },
    stopVoice: () => void rig.calls.push('voice stop'),
    keyDown: () => state.keyDown,
    remove: path => void removed.push(path),
    speaking: () => state.speaking,
    speakingLeft: () => state.speakingLeft,
    holdVoice: seconds => void holds.push(seconds),
    spawn: (args, events) => {
      state.spawns += 1
      if (state.spawnFails)
        return undefined
      const recorder = new FakeRecorder([...args], events)
      recorders.push(recorder)
      return {
        send: line => void recorder.sent.push(line),
        stop: () => {
          recorder.stopped = true
        },
      }
    },
    tip: {
      listening: text => void rig.calls.push(`listening ${text}`),
      live: () => {},
      thinking: text => void rig.calls.push(`thinking ${text}`),
      note: text => void rig.calls.push(`tip ${text}`),
      done: text => void rig.calls.push(`done ${text}`),
      hide: () => {},
    },
    dir: '/home/user/rec',
    mkdir: () => {},
    files: voiceFiles.files,
    paths: PATHS,
    currentDevice: async () => state.device,
    embed: (model, files) => state.embed(model, files),
    download: () => {
      let done: (worked: boolean) => void = () => {}
      const promise = new Promise<boolean>((resolve) => {
        done = resolve
      })
      state.download = done
      return { done: promise, stop: () => done(false) }
    },
    blocked: () => state.blocked,
    now: () => new Date(2026, 0, 2, 3, 4),
  })

  const recorder = (): FakeRecorder => recorders[recorders.length - 1]!
  const live = (): FakeLive => lives[lives.length - 1]!
  /** The recorder says it is there and the keyword model is loaded. */
  const up = (): void => {
    recorder().say({ ready: 900 })
    recorder().say({ wakeReady: 250, words: ['夏目'], skipped: [] })
  }
  let hits = 0
  /** The name call is on, and the recorder hears the word. */
  const hit = (): { live: FakeLive, path: string } => {
    if (!recorder()?.running) {
      ears.wake.arm()
      up()
    }
    rig.calls.length = 0
    const path = `/home/user/rec/wake/wake-${++hits}.wav`
    recorder().say({ hit: '夏目', score: null, voice: null, stream: path })
    return { live: live(), path }
  }
  const streamEnd = (path: string, why = '说完'): void => {
    recorder().say({ streamEnd: path, why, peak: 0.5 })
    recorder().say({ recEnd: 'wake', path, why, cancelled: false })
  }
  /** The pause, the end of the file, and the pass over all of it. */
  const finish = (path: string, text: string, extra: Partial<Transcript> = {}): void => {
    rig.time.advance(config.wakeEnd)
    streamEnd(path)
    live().finished!.done({ text, engine: 'fake', ...extra })
  }

  return Object.assign(rig, {
    ears,
    wakeConfig: config,
    recorders,
    recorder,
    lives,
    live,
    state,
    voiceFiles,
    banked,
    removed,
    holds,
    volume,
    up,
    hit,
    streamEnd,
    finish,
  })
}

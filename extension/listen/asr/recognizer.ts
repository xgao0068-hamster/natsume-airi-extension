/**
 * A recording to text (`asr.lua`). Soniox when it is chosen, then this machine: Whisper, then SenseVoice.
 * While you hold, the words appear from Soniox or from this machine.
 *
 * Audio goes online only when `asr` is `soniox` at the time of the segment. A switch to this machine only
 * holds for all that is on the way, also when it is switched back. The log never has the words.
 */
import type { Scheduler } from '../../watch/say'
import type { RecognitionConfig } from './config'
import type { EnginePool } from './pool'
import type { LiveLine, LiveSession, OpenSocket } from './soniox'
import type { Engine, EngineId, Heard } from './types'
import type { ReadFrom } from './wav'

import { localLive } from './local-live'
import { sonioxConfig, sonioxLive, sonioxWhole } from './soniox'
import { encodeWav, peakOf, pcmOf, tailOf } from './wav'

/** A command of the key or the name call, or dictation into an input field. */
export type SegmentKind = 'cmd' | 'dictate'

/** Below this peak there was no sound, and nothing is recognized. */
export const SILENT_PEAK = 0.001

const HINT_DICTATE = '以下是一句普通话，用简体中文，带标点。'
const HINT_COMMAND = '开头常叫她的名字「夏目」。'

export function whisperHint(kind: SegmentKind): string {
  return kind === 'dictate' ? HINT_DICTATE : HINT_COMMAND
}

/** The files of the recordings. */
export interface AudioFiles {
  readFrom: ReadFrom
  write: (path: string, data: Buffer) => void
  remove: (path: string) => void
}

export interface RecognizerDeps {
  config: () => RecognitionConfig
  time: Scheduler
  log: (event: string, fields?: Record<string, unknown>) => void
  pool: EnginePool
  whisper: Engine
  senseVoice: Engine
  openSocket: OpenSocket
  /** The Soniox key from the keychain. */
  readKey: () => Promise<string | undefined>
  files: AudioFiles
  wakeWords: () => readonly string[]
  /** The peak of a recording whose recorder gave none. */
  readPeak?: (path: string) => Promise<number | undefined>
}

export type Done = (heard: Heard, engine: string) => void

export interface RecognizeRequest {
  kind?: SegmentKind
  onlyLocal?: boolean
  /** From the recorder, from 0 to 1. */
  peak?: number
}

export interface LiveStartOptions {
  /** The name call: it works also with `live` off, and it reports the end of each sentence. */
  call?: boolean
  onEndpoint?: (final: string) => void
  onFail?: (error: string, detail?: string) => void
}

export interface LiveHandle {
  readonly file: string
  state: 'starting' | 'live' | 'done' | 'off' | 'failed' | 'cancelled'
  /** What recognizes: `soniox 实时`, or `本机 whisper`, `本机 sensevoice`, `本机 preview`. */
  label: string
  final: string
  /** How many sentences ended, and how long the last one was, in seconds. */
  sentences: number
  sentenceSeconds?: number
}

interface Live extends LiveHandle {
  onlyLocal: boolean
  kind?: SegmentKind
  peak?: number
  /** Its words are a preview only: the whole recording is recognized after the release. */
  preview?: boolean
  session?: LiveSession
  waiting?: Done
  ended?: number
  stopTimer?: () => void
  cloudCancel?: () => void
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function createRecognizer(deps: RecognizerDeps) {
  const { config, time, log, pool, whisper, senseVoice, files } = deps
  let key: string | undefined
  let keyState: 'unknown' | 'ok' | 'missing' = 'unknown'
  /** What to call for each thing that is on the way online, when local only is chosen. */
  const cloud = new Set<() => void>()
  const soniox = { open: deps.openSocket, time }

  const allowCloud = (): boolean => config().asr === 'soniox'

  const readPeak = deps.readPeak ?? (async (path: string) => {
    const file = files.readFrom(path, 0)
    const pcm = file && pcmOf(file)
    return pcm && peakOf(pcm)
  })

  async function cachedKey(): Promise<string | undefined> {
    // A missing key is read again each time: you can use it as soon as you stored it.
    if (keyState === 'ok')
      return key
    const found = await deps.readKey().catch(() => undefined)
    if (found) {
      key = found
      keyState = 'ok'
    }
    else {
      if (keyState !== 'missing')
        log('soniox.nokey')
      keyState = 'missing'
    }
    return found || undefined
  }

  function forgetKey(service = 'soniox-api'): boolean {
    if (service !== 'soniox-api')
      return false
    key = undefined
    keyState = 'unknown'
    return true
  }

  async function local(file: string, done: Done, kind: SegmentKind): Promise<void> {
    if (!(await whisper.missing())) {
      const heard = await pool.use(whisper, () => whisper.recognize(file, { hint: whisperHint(kind), retry: kind === 'cmd' }))
      if (heard.error !== 'model_missing' && heard.error !== 'asr_error')
        return done(heard, 'whisper')
      log('whisper.failed', { error: heard.error, detail: heard.detail })
    }
    const why = await senseVoice.missing()
    if (why)
      return done({ error: 'local_unavailable', detail: why }, 'sensevoice')
    done(await pool.use(senseVoice, () => senseVoice.recognize(file)), 'sensevoice')
  }

  async function run(file: string, done: Done, { kind = 'cmd', onlyLocal, peak: recorded }: RecognizeRequest): Promise<void> {
    let pinned = onlyLocal === true || !allowCloud()
    const pin = (): void => {
      pinned = true
    }
    if (!pinned)
      cloud.add(pin)
    let secret: string | undefined
    let peak: number | undefined
    try {
      peak = recorded ?? await readPeak(file)
      if (peak !== undefined && peak < SILENT_PEAK)
        return done({ error: 'no_speech', peak }, '录音')
      if (!pinned && peak !== undefined)
        secret = await cachedKey()
    }
    finally {
      cloud.delete(pin)
    }
    const data = !pinned && secret && allowCloud() ? files.readFrom(file, 0) : undefined
    const pcm = data && pcmOf(data)
    if (!pcm || !secret)
      return local(file, done, kind)
    const { url, model, timeout } = config().soniox
    const call = sonioxWhole(soniox, { url, key: secret, config: sonioxConfig(model, { call: false, wakeWords: [] }), pcm, seconds: timeout + 2 })
    cloud.add(call.cancel)
    const heard = await call.result
    cloud.delete(call.cancel)
    if (!allowCloud() || heard.error !== undefined) {
      const status = /^\d+/.exec(heard.detail ?? '')?.[0]
      log('soniox.failed', { error: heard.error ?? 'local_only', status })
      if (status === '401')
        forgetKey()
      return local(file, done, kind)
    }
    if (heard.text === '')
      return done({ error: 'no_speech', peak }, 'soniox')
    done(heard, 'soniox')
  }

  function recognize(file: string, done: Done, request: RecognizeRequest = {}): void {
    run(file, done, request).catch((error) => {
      log('recognize.failed', { error: reasonOf(error) })
      done({ error: 'local_unavailable', detail: reasonOf(error) }, '录音')
    })
  }

  function unpin(live: Live): void {
    if (live.cloudCancel)
      cloud.delete(live.cloudCancel)
    live.cloudCancel = undefined
  }

  function stopTimer(live: Live): void {
    live.stopTimer?.()
    live.stopTimer = undefined
  }

  function takeWaiting(live: Live): Done | undefined {
    const waiting = live.waiting
    live.waiting = undefined
    return waiting
  }

  function whole(live: Live, done: Done): void {
    recognize(live.file, done, { onlyLocal: live.onlyLocal, kind: live.kind, peak: live.peak })
  }

  function cancel(handle: LiveHandle | undefined): void {
    const live = handle as Live | undefined
    if (!live)
      return
    live.waiting = undefined
    unpin(live)
    if (live.state === 'live' || live.state === 'starting')
      live.state = 'cancelled'
    stopTimer(live)
    const session = live.session
    live.session = undefined
    session?.cancel()
  }

  function settle(live: Live, text: string, parts: string | undefined): void {
    if (live.state !== 'live')
      return
    live.state = 'done'
    live.session = undefined
    unpin(live)
    stopTimer(live)
    const waiting = takeWaiting(live)
    if (!waiting)
      return
    const trimmed = text.trim()
    const ms = Math.floor((time.now() - (live.ended ?? time.now())) * 1000)
    if (trimmed !== '')
      return waiting({ text: trimmed, ms, parts }, live.label)
    void Promise.resolve(live.peak ?? readPeak(live.file))
      .catch(() => undefined)
      .then(peak => waiting({ error: 'no_speech', peak: peak ?? 1, ms }, live.label))
  }

  function fail(live: Live, error: string, detail: string | undefined, options: LiveStartOptions): void {
    if (live.state !== 'live')
      return
    live.state = 'failed'
    unpin(live)
    // What Soniox says can repeat the terms that were sent: only the code at its start is kept.
    const kept = error === 'soniox' ? /^\d+/.exec(detail ?? '')?.[0] ?? '?' : detail
    log('live.failed', { error, detail: kept })
    if (kept?.startsWith('401'))
      forgetKey()
    stopTimer(live)
    const session = live.session
    live.session = undefined
    session?.cancel()
    live.onlyLocal ||= error === 'net' || error === 'timeout' || error === 'local_only'
    const waiting = takeWaiting(live)
    if (waiting)
      whole(live, waiting)
    options.onFail?.(error, kept)
  }

  function sendEnd(live: Live, options: LiveStartOptions): void {
    const seconds = config().soniox.final
    live.stopTimer = time.after(seconds, () => fail(live, 'timeout', `no result ${seconds} s after the release`, options))
    live.session?.end()
  }

  function received(live: Live, line: LiveLine, onText: ((final: string, pending: string) => void) | undefined, options: LiveStartOptions): void {
    switch (line.type) {
      case 'ready':
        log('live.ready', { ms: line.ms })
        return
      case 'endpoint':
        live.final = line.final
        live.sentences++
        live.sentenceSeconds = line.seconds
        if (live.state === 'live')
          options.onEndpoint?.(live.final)
        return
      case 'partial':
        live.final = line.final
        if (live.state === 'live')
          onText?.(line.final, line.pending)
        return
      case 'text':
        return settle(live, line.text, line.parts)
      case 'error':
        return fail(live, line.error, line.detail, options)
    }
  }

  /** One piece of sound of the local live recognition, through a file beside the recording. */
  async function piece(engine: Engine, live: Live, samples: Float32Array): Promise<Heard> {
    const path = `${live.file}.seg.wav`
    files.write(path, encodeWav(samples))
    try {
      const kind = live.kind ?? 'cmd'
      const options = engine.id === 'whisper' ? { hint: whisperHint(kind), retry: kind === 'cmd' } : {}
      return await pool.use(engine, () => engine.recognize(path, options))
    }
    finally {
      files.remove(path)
    }
  }

  async function startLocal(live: Live, emit: (line: LiveLine) => void, options: LiveStartOptions): Promise<void> {
    live.onlyLocal = true
    // No live words: the whole recording is recognized after the release.
    const off = (): void => {
      live.state = 'off'
      const waiting = takeWaiting(live)
      if (waiting)
        whole(live, waiting)
    }
    // The name call takes Whisper; while its model is not there, SenseVoice. The key takes a preview.
    const engine: Engine = options.call && !(await whisper.missing()) ? whisper : senseVoice
    if (engine === senseVoice && await senseVoice.missing()) {
      if (live.state === 'starting')
        off()
      return
    }
    if (live.state !== 'starting')
      return
    const id: EngineId = engine.id
    live.label = `本机 ${options.call ? id : 'preview'}`
    live.preview = !options.call
    // Released already: a preview is of no use.
    if (live.preview && live.waiting) {
      const waiting = takeWaiting(live)!
      cancel(live)
      return whole(live, waiting)
    }
    void pool.warm(engine)
    live.session = localLive(
      { time, tail: tailOf(live.file, files.readFrom), engine: id, recognize: samples => piece(engine, live, samples) },
      { end: config().localEnd },
      emit,
    )
    live.state = 'live'
    if (live.waiting)
      sendEnd(live, options)
  }

  async function launch(live: Live, onText: ((final: string, pending: string) => void) | undefined, options: LiveStartOptions): Promise<void> {
    if (live.state !== 'starting')
      return
    unpin(live)
    const emit = (line: LiveLine): void => received(live, line, onText, options)
    if (live.onlyLocal || !allowCloud() || keyState !== 'ok' || !key)
      return startLocal(live, emit, options)
    const { url, model } = config().soniox
    live.state = 'live'
    live.cloudCancel = () => fail(live, 'local_only', 'switched to local only', options)
    cloud.add(live.cloudCancel)
    const settings = sonioxConfig(model, { call: options.call === true, wakeWords: deps.wakeWords() })
    live.session = sonioxLive(soniox, { url, key, config: settings, tail: tailOf(live.file, files.readFrom) }, emit)
    if (live.waiting)
      sendEnd(live, options)
  }

  /** Starts when the key was held long enough, or at the wake word. */
  function liveStart(file: string, onText?: (final: string, pending: string) => void, options: LiveStartOptions = {}): LiveHandle {
    const live: Live = { file, state: 'starting', label: 'soniox 实时', final: '', sentences: 0, onlyLocal: !allowCloud(), kind: options.call ? 'cmd' : undefined }
    const pinLocal = (): void => {
      live.onlyLocal = true
    }
    if (!config().live && !options.call) {
      live.state = 'off'
      if (!live.onlyLocal) {
        live.cloudCancel = pinLocal
        cloud.add(pinLocal)
      }
      return live
    }
    const start = (): void => {
      launch(live, onText, options).catch((error) => {
        log('live.failed', { error: 'start', detail: reasonOf(error) })
        live.state = 'off'
        const waiting = takeWaiting(live)
        if (waiting)
          whole(live, waiting)
      })
    }
    if (live.onlyLocal) {
      start()
    }
    else {
      live.cloudCancel = pinLocal
      cloud.add(pinLocal)
      void cachedKey().then(start)
    }
    return live
  }

  /** The recording is complete: the result of the live recognition, or of the whole recording. */
  function liveFinish(handle: LiveHandle | undefined, file: string, done: Done, { kind, peak }: { kind?: SegmentKind, peak?: number } = {}): void {
    const live = handle as Live | undefined
    const segment = live?.kind ?? kind ?? 'cmd'
    if (live) {
      live.kind = segment
      live.peak = peak
    }
    if (!live || (live.state !== 'live' && live.state !== 'starting')) {
      if (live)
        unpin(live)
      return recognize(file, done, { onlyLocal: live?.onlyLocal, kind: segment, peak })
    }
    if (live.preview) {
      cancel(live)
      return recognize(file, done, { onlyLocal: true, kind: segment, peak })
    }
    live.waiting = done
    live.ended = time.now()
    // While it starts, the end goes out as soon as it runs.
    if (live.state === 'live')
      sendEnd(live, {})
  }

  return {
    recognize,
    liveStart,
    liveFinish,
    liveCancel: cancel,
    forgetKey,
    keyState: () => keyState,
    /** The setting `asr` changed. */
    modeChanged() {
      if (allowCloud())
        return
      const active = [...cloud]
      cloud.clear()
      for (const stop of active)
        stop()
    },
    /** At the key press or the wake word: loads what the next sentence needs. */
    async warm(): Promise<void> {
      if (!(await whisper.missing()))
        void pool.warm(whisper)
      if (!(await senseVoice.missing()))
        void pool.warm(senseVoice)
    },
    /**
     * Loads Whisper once, after its install or from the settings page: the first start compiles the Metal
     * shaders, and that must not be the first sentence. False when it could not load.
     */
    async prime(): Promise<boolean> {
      if (await whisper.missing())
        return false
      const start = time.now()
      const loaded = await pool.warm(whisper)
      log('whisper.primed', { loaded, ms: Math.floor((time.now() - start) * 1000) })
      return loaded
    },
  }
}

export type Recognizer = ReturnType<typeof createRecognizer>

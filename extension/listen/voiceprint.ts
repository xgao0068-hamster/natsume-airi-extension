/**
 * Recording the voiceprint, the port of `natsume-listen/vpenroll.lua` and of `voiceprint.py enroll`: five
 * sentences, one profile for each microphone, and the old one stays unless the new one is good. The
 * recordings and the profile stay on this Mac.
 *
 * The recorder gives the embedding of each file; the mean and the judgement are here. The log has no words
 * and no device name.
 */
import type { Scheduler } from '../watch/say'
import type { Microphone, Segment } from './mic'

import { basename, dirname, join } from 'node:path'

import { isRecord } from './text'

export const VOICEPRINT_LINES: readonly string[] = Object.freeze([
  '夏目，打开 Safari',
  '夏目，今天天气怎么样',
  '夏目，暂停一下音乐',
  '帮我把这段话翻成英文',
  '夏目，明天早上八点提醒我开会',
])
export const SENTENCE_SECONDS = 4.5
export const READY_SECONDS = 2
export const START_SECONDS = 0.5
export const BETWEEN_SECONDS = 0.6
export const MIN_SENTENCES = 4
export const MIN_LIKENESS = 0.6
export const UNKNOWN_DEVICE = '未知设备'

export const SPEAKER_MODEL = Object.freeze({
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx',
  bytes: 28281164,
  sha256: 'aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2',
})

export interface VoiceprintPaths {
  model: string
  profile: string
  recordings: string
}

/** The same places as Hammerspoon uses, so that either side reads what the other wrote. */
export function voiceprintPaths(home: string): VoiceprintPaths {
  const speaker = join(home, 'Library/Caches/zhimo-natsume/speaker')
  return {
    model: join(speaker, 'campplus_zh_en_advanced.onnx'),
    profile: join(home, 'Library/Application Support/zhimo-natsume/声纹.json'),
    recordings: join(speaker, '录音'),
  }
}

export interface DeviceProfile {
  n?: number
  date?: string
  emb: number[]
}

export interface Profile {
  version: 2
  model?: string
  devices: Record<string, DeviceProfile>
}

export interface VoiceprintFiles {
  read: (path: string) => string | undefined
  write: (path: string, text: string) => void
  rename: (from: string, to: string) => void
  remove: (path: string) => void
  /** `undefined`: there is no such file. */
  size: (path: string) => number | undefined
  sha256: (path: string) => string | undefined
  mkdir: (dir: string) => void
}

/** `voiceprint.py` of the first version wrote one vector without a device. */
export function parseProfile(text: string | undefined): Profile | undefined {
  if (text === undefined)
    return undefined
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return undefined
  }
  if (!isRecord(value))
    return undefined
  const model = typeof value.model === 'string' ? value.model : undefined
  if (isRecord(value.devices))
    return { version: 2, model, devices: value.devices as Record<string, DeviceProfile> }
  return { version: 2, model, devices: { [UNKNOWN_DEVICE]: { emb: value.emb as number[], n: value.n as number, date: value.date as string } } }
}

const dot = (a: readonly number[], b: readonly number[]): number => a.reduce((sum, value, index) => sum + value * b[index]!, 0)
const rounded = (value: number, places: number): number => Math.round(value * 10 ** places) / 10 ** places

/** The normalized mean of the normalized vectors, and how like it each of them is, the least first. */
export function meanVoice(vectors: readonly (readonly number[])[]): { mean: number[], likeness: number[] } {
  const sum = vectors[0]!.map((_, index) => vectors.reduce((total, vector) => total + vector[index]!, 0) / vectors.length)
  const norm = Math.sqrt(dot(sum, sum))
  const mean = sum.map(value => value / norm)
  return { mean, likeness: vectors.map(vector => rounded(dot(vector, mean), 3)).sort((a, b) => a - b) }
}

const two = (value: number): string => String(value).padStart(2, '0')

function dateText(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`
}

export interface VoiceprintTip {
  listening: (text: string) => void
  thinking: (text: string) => void
  note: (text: string, seconds: number) => void
  done: (text: string, seconds: number) => void
}

export interface VoiceprintDeps {
  time: Scheduler
  log: (event: string, fields?: Record<string, unknown>) => void
  mic: Pick<Microphone, 'open' | 'cancel'>
  wake: { hold: (reason: 'voiceprint', on: boolean) => void, restart: (why: string) => void }
  tip: VoiceprintTip
  files: VoiceprintFiles
  paths: VoiceprintPaths
  /** The name of the default microphone, as Hammerspoon reads it. */
  currentDevice: () => Promise<string | undefined>
  /** One embedding for each file, in order. `null`: there is no usable voice in it. */
  embed: (model: string, files: readonly string[]) => Promise<(number[] | null)[]>
  download: (url: string, destination: string) => { done: Promise<boolean>, stop: () => void }
  /** Why it cannot record now, such as a helper that is missing. */
  blocked: () => string | undefined
  /** You speak, or a name call is in work. */
  busy: () => boolean
  /** `listen.voiceprint`. */
  enabled: () => boolean
  now: () => Date
}

export type Done = { ok: true } | { ok: false, why: string }

export interface VoiceprintStatus {
  /** The speaker model is there. */
  model: boolean
  devices: { name: string, date?: string, n?: number }[]
  mic: string
  profile?: { date?: string, n?: number }
  on: boolean
  phase?: 'prep' | 'rec' | 'enroll' | 'download'
  i?: number
  total: number
  line?: string
  /** The microphone that is being recorded. */
  device?: string
  last?: { ok: boolean, msg: string }
  blocked?: string
  ready: boolean
}

interface Job {
  phase?: 'prep' | 'rec' | 'enroll' | 'download'
  i?: number
  line?: string
  device?: string
  segment?: Segment
  timers: (() => void)[]
  onUpdate?: () => void
  /** The name call is held for it. */
  held: boolean
  stopDownload?: () => void
}

export class Voiceprint {
  private readonly deps: VoiceprintDeps
  private job: Job | undefined
  private last: { ok: boolean, msg: string } | undefined

  constructor(deps: VoiceprintDeps) {
    this.deps = deps
  }

  private read(): Profile | undefined {
    return parseProfile(this.deps.files.read(this.deps.paths.profile))
  }

  /** Writes a new file beside it and then puts it in its place. */
  private write(profile: Profile): void {
    const { files, paths } = this.deps
    files.mkdir(dirname(paths.profile))
    const next = `${paths.profile}.new`
    files.write(next, JSON.stringify(profile))
    files.rename(next, paths.profile)
  }

  private async device(): Promise<string> {
    return await this.deps.currentDevice() ?? 'default'
  }

  private update(): void {
    this.job?.onUpdate?.()
  }

  private later(job: Job, seconds: number, run: () => void): void {
    job.timers.push(this.deps.time.after(seconds, () => {
      if (this.job === job)
        run()
    }))
  }

  private finish(ok: boolean, msg: string): void {
    const job = this.job
    if (job) {
      for (const stop of job.timers)
        stop()
      if (job.held)
        this.deps.wake.hold('voiceprint', false)
    }
    this.job = undefined
    this.last = { ok, msg }
    this.deps.log('voiceprint.enroll', { ok })
    if (ok)
      this.deps.tip.done(msg, 3)
    else
      this.deps.tip.note(msg, 3)
    job?.onUpdate?.()
  }

  /** Stop on the page, or the end of the process: the old voiceprint stays. */
  cancel(why = '停了'): void {
    const job = this.job
    if (!job)
      return
    job.stopDownload?.()
    const segment = job.segment
    job.segment = undefined
    if (segment)
      this.deps.mic.cancel(segment)
    this.finish(false, `没录完（${why}），还用原来的声纹`)
  }

  /** Records five sentences for the microphone that is in use now. `onUpdate` is called at each step. */
  async enroll(onUpdate?: () => void): Promise<Done> {
    const { files, paths, blocked, busy, wake, log } = this.deps
    if (this.job)
      return { ok: false, why: '正在录' }
    if (files.size(paths.model) === undefined)
      return { ok: false, why: '还没有声纹模型' }
    const why = blocked()
    if (why)
      return { ok: false, why: `录不了：${why}` }
    if (busy())
      return { ok: false, why: '正在听别的，等一下再录' }
    const job: Job = { timers: [], onUpdate, held: true }
    this.job = job
    this.last = undefined
    // The sentences have her name: the keyword model does not listen for them.
    wake.hold('voiceprint', true)
    files.mkdir(paths.recordings)
    const device = await this.device()
    if (this.job !== job)
      return { ok: false, why: '停了' }
    job.device = device
    log('voiceprint.start')
    this.later(job, START_SECONDS, () => this.prepare(job, 0))
    this.update()
    return { ok: true }
  }

  private prepare(job: Job, index: number): void {
    const line = VOICEPRINT_LINES[index]
    if (line === undefined) {
      void this.compute(job)
      return
    }
    job.phase = 'prep'
    job.i = index + 1
    job.line = line
    this.update()
    this.deps.tip.note(`第 ${index + 1}/${VOICEPRINT_LINES.length} 句，准备：「${line}」`, READY_SECONDS)
    this.later(job, READY_SECONDS, () => void this.capture(job, index, line))
  }

  private async capture(job: Job, index: number, line: string): Promise<void> {
    const { tip, mic, files, paths } = this.deps
    job.phase = 'rec'
    this.update()
    tip.listening(`念：「${line}」`)
    const device = await this.device()
    if (this.job !== job)
      return
    if (device !== job.device) {
      this.finish(false, '录到一半换了麦克风，还用原来的，再录一次')
      return
    }
    const path = join(paths.recordings, `${index + 1}.wav`)
    // The recorder does not write over a file.
    files.remove(path)
    // The same stream as the name call hears, with echo cancellation.
    const opened = mic.open('voiceprint', {
      pre: 0,
      max: SENTENCE_SECONDS,
      path,
      onEnd: (segment, end) => {
        if (this.job !== job || job.segment !== segment)
          return
        job.segment = undefined
        if (end.why !== '太长') {
          this.finish(false, `录音断了（${end.why}），还用原来的，再录一次`)
          return
        }
        this.later(job, BETWEEN_SECONDS, () => this.prepare(job, index + 1))
      },
    })
    if (!opened.ok) {
      this.finish(false, `麦克风在忙（${opened.error}），还用原来的，再录一次`)
      return
    }
    job.segment = opened.segment
  }

  private async compute(job: Job): Promise<void> {
    const { tip, embed, paths, wake, now } = this.deps
    job.phase = 'enroll'
    job.line = undefined
    this.update()
    tip.thinking('在算声纹…')
    // The recorder goes on through a change of microphone: the last sentence may be of two.
    const changed = await this.device() !== job.device
    if (this.job !== job)
      return
    if (changed) {
      this.finish(false, '录到一半换了麦克风，还用原来的，再录一次')
      return
    }
    let vectors: (number[] | null)[]
    try {
      vectors = await embed(paths.model, VOICEPRINT_LINES.map((_, index) => join(paths.recordings, `${index + 1}.wav`)))
    }
    catch (error) {
      if (this.job === job)
        this.finish(false, `声纹没算成：${error instanceof Error ? error.message : typeof error}`)
      return
    }
    if (this.job !== job)
      return
    const usable = vectors.filter((vector): vector is number[] => vector !== null)
    if (usable.length === 0) {
      this.finish(false, '声纹没算成：没有能用的录音')
      return
    }
    const { mean, likeness } = meanVoice(usable)
    const least = likeness[0]!
    // A sentence that was not said, or another sound over it: the old one stays.
    if (usable.length < MIN_SENTENCES || !(least >= MIN_LIKENESS)) {
      this.finish(false, `有一句没录清楚（${usable.length} 句能用、最不像的 ${least.toFixed(2)}），还用原来的，再录一次`)
      return
    }
    const device = job.device!
    try {
      this.write({
        version: 2,
        model: basename(paths.model),
        devices: {
          ...this.read()?.devices,
          [device]: { n: usable.length, date: dateText(now()), emb: mean.map(value => rounded(value, 6)) },
        },
      })
    }
    catch {
      this.finish(false, '声纹没算成：写不进去')
      return
    }
    wake.restart('声纹更新了')
    this.finish(true, `「${device}」的声纹录好了（${usable.length} 句）`)
  }

  /** Deletes the one of a microphone. Without any left she does not check the voice. */
  forget(name: string): Done {
    const { files, paths, wake, log } = this.deps
    if (this.job)
      return { ok: false, why: '正在录' }
    const profile = this.read()
    if (!profile || !Object.hasOwn(profile.devices, name))
      return { ok: false, why: '没有这一份' }
    const { [name]: _gone, ...devices } = profile.devices
    try {
      if (Object.keys(devices).length === 0)
        files.remove(paths.profile)
      else
        this.write({ ...profile, devices })
    }
    catch {
      return { ok: false, why: '写不进去' }
    }
    this.last = { ok: true, msg: `删了「${name}」的声纹` }
    log('voiceprint.forget')
    wake.restart('声纹更新了')
    return { ok: true }
  }

  /** Only on a press of the button. The file takes its place when the size and the SHA-256 are right. */
  download(onUpdate?: () => void): Done {
    const { files, paths, download } = this.deps
    if (this.job)
      return { ok: false, why: '正在忙' }
    if (files.size(paths.model) !== undefined)
      return { ok: false, why: '已经有了' }
    files.mkdir(dirname(paths.model))
    const job: Job = { phase: 'download', timers: [], onUpdate, held: false }
    this.job = job
    this.last = undefined
    const part = `${paths.model}.part`
    const request = download(SPEAKER_MODEL.url, part)
    job.stopDownload = request.stop
    void request.done.then((worked) => {
      if (this.job !== job)
        return
      const wrong = !worked
        ? '没下到'
        : files.size(part) !== SPEAKER_MODEL.bytes ? '大小不对' : files.sha256(part) !== SPEAKER_MODEL.sha256 ? '校验不符' : undefined
      if (wrong) {
        files.remove(part)
        this.finish(false, `声纹模型没下成（${wrong}），看看网络再试`)
        return
      }
      files.rename(part, paths.model)
      this.finish(true, '声纹模型下好了，可以录了')
    })
    this.update()
    return { ok: true }
  }

  /** What the row of the settings page shows. */
  async status(): Promise<VoiceprintStatus> {
    const { files, paths, blocked, enabled } = this.deps
    const mic = await this.device()
    const devices = Object.entries(this.read()?.devices ?? {})
      .map(([name, device]) => ({ name, date: device.date, n: device.n }))
      .sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    const mine = devices.find(device => device.name === mic)
    const model = files.size(paths.model) !== undefined
    const why = blocked()
    let last = this.last
    // The page shows `last` only: without a job the reason why it cannot record stands there.
    if (why && !this.job) {
      const msg = last && last.msg !== why && !last.msg.includes(why) ? `${last.msg}。${why}` : why
      last = { ok: false, msg }
    }
    return {
      model,
      devices,
      mic,
      profile: mine && { date: mine.date, n: mine.n },
      on: enabled(),
      phase: this.job?.phase,
      i: this.job?.i,
      total: VOICEPRINT_LINES.length,
      line: this.job?.line,
      device: this.job?.device,
      last,
      blocked: why,
      ready: model && !why,
    }
  }
}

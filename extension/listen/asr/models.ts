/**
 * The models of the helpers: what is on disk, and the download when you press the button (`models.lua`,
 * `repair_model.py`). Each download has a fixed SHA-256, continues where it broke off, and replaces nothing
 * until the new files are checked. What was there before is kept beside it.
 */
import type { Scheduler } from '../../watch/say'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, rename, rm, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'

import manifest from '../../../hammerspoon/plugins/natsume-listen/voice-models.json'

export type ModelKind = 'kws' | 'asr' | 'speaker' | 'whisper'

export interface ModelFile {
  name: string
  sha256: string
  size?: number
}

export interface ModelSpec {
  url: string
  /** Of a package: it is unpacked, and `directory` must hold `files`. */
  archive?: { directory: string, sha256: string }
  /** A single file is its own package. */
  files: readonly ModelFile[]
}

const SHERPA = 'https://github.com/k2-fsa/sherpa-onnx/releases/download'
const WHISPER_REVISION = '5359861c739e955e79d9a303bcbc70fb988958b1'

function sherpaSpec(kind: 'kws' | 'asr'): ModelSpec {
  const { directory, archive_sha256: sha256, files } = manifest[kind]
  return { url: `${SHERPA}/${kind}-models/${directory}.tar.bz2`, archive: { directory, sha256 }, files: Object.values(files) }
}

/** The keyword and SenseVoice models are those of `voice-models.json`. */
export const MODELS: Readonly<Record<ModelKind, ModelSpec>> = {
  kws: sherpaSpec('kws'),
  asr: sherpaSpec('asr'),
  speaker: {
    url: `${SHERPA}/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx`,
    files: [{ name: 'campplus_zh_en_advanced.onnx', sha256: 'aa3cfc16963a10586a9393f5035d6d6b57e98d358b347f80c2a30bf4f00ceba2' }],
  },
  whisper: {
    url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${WHISPER_REVISION}/ggml-large-v3-turbo-q5_0.bin`,
    files: [{ name: 'ggml-large-v3-turbo-q5_0.bin', sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' }],
  },
}

export type Fetch = (url: string, init: { headers: Record<string, string>, signal: AbortSignal }) => Promise<{
  status: number
  body: AsyncIterable<Uint8Array> | null
}>

export interface ModelDeps {
  /** `~/Library/Caches/zhimo-natsume`. */
  cache: string
  time: Scheduler
  log: (event: string, fields?: Record<string, unknown>) => void
  fetch?: Fetch
  extract?: (archive: string, into: string) => Promise<void>
  /** After a download: Whisper is loaded once then. */
  installed?: (kind: ModelKind) => void
  specs?: Readonly<Record<ModelKind, ModelSpec>>
}

/** A download without new data for this long is broken off. */
const STALL_SECONDS = 60

const untar = async (archive: string, into: string): Promise<void> => {
  await promisify(execFile)('/usr/bin/tar', ['-xjf', archive, '-C', into])
}

export async function sha256Of(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path))
    hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function matches(path: string, sha256: string): Promise<boolean> {
  return sha256Of(path).then(digest => digest === sha256, () => false)
}

export function createModels({ cache, time, log, fetch: get = fetch, extract = untar, installed, specs = MODELS }: ModelDeps) {
  /** The digest of a file that did not change since it was computed. */
  const verified = new Map<string, { stamp: string, digest: string }>()
  const running = new Map<ModelKind, Promise<void>>()
  const failed = new Set<ModelKind>()

  const where = (kind: ModelKind): string => join(cache, kind)

  /** What a helper gets: the folder of a package, or the single file. */
  function path(kind: ModelKind): string {
    const spec = specs[kind]
    return join(where(kind), spec.archive?.directory ?? spec.files[0]!.name)
  }

  async function digestOf(file: string, stamp: string, settled: boolean): Promise<string> {
    const last = verified.get(file)
    if (last?.stamp === stamp)
      return last.digest
    const digest = await sha256Of(file)
    // A rewrite of the same length within the same second can keep the times.
    if (settled)
      verified.set(file, { stamp, digest })
    else
      verified.delete(file)
    return digest
  }

  async function fileProblem(file: string, item: ModelFile): Promise<string | undefined> {
    const found = await stat(file).catch(() => undefined)
    if (!found?.isFile()) {
      verified.delete(file)
      return `缺 ${item.name}`
    }
    if (item.size !== undefined && found.size !== item.size) {
      verified.delete(file)
      return `${item.name} 大小不符`
    }
    const stamp = [found.ino, found.dev, found.size, found.mtimeMs, found.ctimeMs].join(':')
    const settled = time.now() > Math.max(found.mtimeMs, found.ctimeMs) / 1000 + 1
    try {
      return await digestOf(file, stamp, settled) === item.sha256 ? undefined : `${item.name} 摘要不符`
    }
    catch {
      return `${item.name} 读不了`
    }
  }

  async function folderProblem(folder: string, files: readonly ModelFile[]): Promise<string | undefined> {
    for (const item of files) {
      const problem = await fileProblem(join(folder, item.name), item)
      if (problem)
        return problem
    }
    return undefined
  }

  /** Nothing when the model is complete. */
  function problem(kind: ModelKind): Promise<string | undefined> {
    const spec = specs[kind]
    return folderProblem(spec.archive ? path(kind) : where(kind), spec.files)
  }

  /** Downloads to `<target>.part`, continuing it, and renames it once its SHA-256 is right. */
  async function download1(url: string, target: string, sha256: string): Promise<void> {
    const part = `${target}.part`
    const had = await stat(part).then(found => found.size, () => 0)
    const abort = new AbortController()
    let stop = (): void => {}
    const alive = (): void => {
      stop()
      stop = time.after(STALL_SECONDS, () => abort.abort(new Error('下载没有新数据')))
    }
    try {
      alive()
      const response = await get(url, { headers: had > 0 ? { Range: `bytes=${had}-` } : {}, signal: abort.signal })
      // 416: there is nothing after what we have. The digest decides.
      if (!(had > 0 && response.status === 416)) {
        if ((response.status !== 200 && response.status !== 206) || !response.body)
          throw new Error(`下载失败（HTTP ${response.status}）`)
        const file = await open(part, response.status === 206 ? 'a' : 'w')
        try {
          for await (const chunk of response.body) {
            alive()
            await file.writeFile(chunk)
          }
        }
        finally {
          await file.close()
        }
      }
    }
    finally {
      stop()
    }
    if (!await matches(part, sha256)) {
      await rm(part, { force: true })
      throw new Error('下载包的 SHA-256 不符，请重新下载')
    }
    await rename(part, target)
  }

  /** Moves what is at `target` aside, then `candidate` to `target`. */
  async function replace(candidate: string, target: string, folder: string): Promise<void> {
    let backup: string | undefined
    if (await lstat(target).then(() => true, () => false)) {
      backup = join(await mkdtemp(join(folder, '.没装完-')), basename(target))
      await rename(target, backup)
    }
    try {
      await rename(candidate, target)
    }
    catch (error) {
      if (backup)
        await rename(backup, target)
      throw error
    }
    if (backup)
      log('model.kept_old', { path: backup })
  }

  async function install(kind: ModelKind): Promise<void> {
    const spec = specs[kind]
    const folder = where(kind)
    await mkdir(folder, { recursive: true })
    const { archive } = spec
    if (!archive) {
      const target = path(kind)
      const candidate = `${target}.new`
      await download1(spec.url, candidate, spec.files[0]!.sha256)
      return replace(candidate, target, folder)
    }
    const saved = join(folder, `${archive.directory}.tar.bz2`)
    // A damaged package of before is downloaded again.
    if (!await matches(saved, archive.sha256))
      await download1(spec.url, saved, archive.sha256)
    const unpacked = await mkdtemp(join(folder, '.解压中-'))
    try {
      await extract(saved, unpacked)
      const candidate = join(unpacked, archive.directory)
      if (await folderProblem(candidate, spec.files))
        throw new Error('解压后的词表或权重校验失败')
      await replace(candidate, path(kind), folder)
    }
    finally {
      await rm(unpacked, { recursive: true, force: true })
    }
  }

  /** Only from the button. A second press waits for the download that runs. */
  function download(kind: ModelKind): Promise<void> {
    const current = running.get(kind)
    if (current)
      return current
    failed.delete(kind)
    const next = (async () => {
      if (!await problem(kind))
        return
      await install(kind)
      installed?.(kind)
    })()
      .catch((error: unknown) => {
        failed.add(kind)
        log('model.failed', { kind, error: error instanceof Error ? error.message : String(error) })
        throw error
      })
      .finally(() => running.delete(kind))
    running.set(kind, next)
    return next
  }

  /** The line of the voice page about local recognition. */
  async function statusText(kind: 'whisper' | 'asr'): Promise<string> {
    if (kind === 'whisper' && running.has(kind))
      return '正在下载 Whisper 模型'
    const why = await problem(kind)
    if (kind === 'asr')
      return why ? `SenseVoice 模型不完整（${why}）` : 'SenseVoice 模型可用'
    if (!why)
      return 'Whisper 模型已就绪'
    if (failed.has(kind))
      return 'Whisper 模型下载失败，请重试'
    const fallback = await problem('asr')
    return fallback
      ? `Whisper 模型未下载；SenseVoice 也不能用（${fallback}）。下载 Whisper 或补上 SenseVoice 后才能本机识别`
      : 'Whisper 模型未下载，可先使用 SenseVoice'
  }

  return { path, problem, download, downloading: (kind: ModelKind) => running.has(kind), statusText }
}

export type Models = ReturnType<typeof createModels>

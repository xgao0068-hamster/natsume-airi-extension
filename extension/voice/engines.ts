/**
 * The two places that make a sound: Fish Audio and the local GPT-SoVITS. The network and the key come in as
 * ports, so a test needs neither. The values are those of `voice.lua`.
 *
 * The key is read from the login keychain for each request, stays in memory, and goes only into the request
 * header. Nothing here logs or returns it.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { FISH_VOICE, SOVITS_VOICE } from './synth'

export interface HttpRequest {
  method: 'GET' | 'POST'
  url: string
  headers?: Record<string, string>
  body?: string
  timeoutMs: number
}

/** `unreachable`: the name did not resolve or no connection was made. A slow answer is not that. */
export type HttpResult
  = | { kind: 'response', status: number, body: Uint8Array }
    | { kind: 'unreachable' }
    | { kind: 'failed' }

export type Http = (request: HttpRequest) => Promise<HttpResult>

/** The network errors of Chromium that stand for `curl` 6 and 7: no name, or no connection. */
const UNREACHABLE = /ERR_(?:NAME_NOT_RESOLVED|CONNECTION_REFUSED|CONNECTION_FAILED|INTERNET_DISCONNECTED|ADDRESS_UNREACHABLE|PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED|NETWORK_ACCESS_DENIED)|ECONNREFUSED|ENOTFOUND|EAI_AGAIN/

export function classifyHttpError(error: unknown): HttpResult {
  const text = error instanceof Error ? `${error.message} ${String((error as { cause?: { code?: unknown } }).cause?.code ?? '')}` : ''
  return { kind: UNREACHABLE.test(text) ? 'unreachable' : 'failed' }
}

/** A sound of this size or less is only a header. */
const MIN_SOUND_BYTES = 44

export async function soundExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).size > MIN_SOUND_BYTES
  }
  catch {
    return false
  }
}

/** Writes the sound under a name of its own and then moves it into place, so no half sound is ever played. */
async function save(out: string, body: Uint8Array): Promise<boolean> {
  if (body.byteLength <= MIN_SOUND_BYTES)
    return false
  const part = `${out}.${randomUUID()}.part`
  try {
    await mkdir(dirname(out), { recursive: true })
    await writeFile(part, body)
    await rename(part, out)
    return true
  }
  catch {
    await rm(part, { force: true }).catch(() => {})
    return soundExists(out)
  }
}

export interface FishOptions {
  http: Http
  /** The key of the keychain, or `undefined` when there is none. */
  readKey: () => Promise<string | undefined>
  now: () => number
  timeoutMs: () => number
}

export function fishEngine(options: FishOptions): (text: string, out: string) => Promise<boolean> {
  let downUntil = 0
  let lastKey: string | undefined
  return async (text, out) => {
    const key = await options.readKey()
    // A new key is a new chance.
    if (key !== lastKey)
      downUntil = 0
    lastKey = key
    if (key === undefined || options.now() < downUntil)
      return false
    const result = await options.http({
      method: 'POST',
      url: FISH_VOICE.url,
      headers: { 'Authorization': `Bearer ${key}`, 'model': FISH_VOICE.model, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        reference_id: FISH_VOICE.voice,
        format: 'wav',
        sample_rate: 44100,
        latency: FISH_VOICE.latency,
        normalize: true,
        temperature: FISH_VOICE.temperature,
        top_p: FISH_VOICE.topP,
      }),
      timeoutMs: options.timeoutMs(),
    })
    if (result.kind === 'unreachable')
      downUntil = options.now() + FISH_VOICE.pauseMs
    return result.kind === 'response' && result.status === 200 && await save(out, result.body)
  }
}

export interface SovitsOptions {
  http: Http
  /** The folder of the natsume project. */
  root: () => string
  /** Whether the Python of GPT-SoVITS is installed. */
  installed: (python: string) => Promise<boolean>
  /** Starts the server, apart from this process: it goes on when this one ends. */
  launch: (command: { python: string, args: string[], cwd: string }) => void
  now: () => number
}

/** A server that was started is given this long to come up before it is started again. */
const SOVITS_STARTUP_MS = 180_000

export function sovitsEngine(options: SovitsOptions): (text: string, out: string) => Promise<boolean> {
  let weights = false
  let startedAt: number | undefined
  const base = `http://127.0.0.1:${SOVITS_VOICE.port}`
  const ok = async (request: HttpRequest) => {
    const result = await options.http(request)
    return result.kind === 'response' && result.status === 200 ? result : undefined
  }
  const file = (path: string) => join(options.root(), path)

  /** When it is not installed, nothing happens and nothing is said. */
  async function start(): Promise<void> {
    if (startedAt !== undefined && options.now() - startedAt < SOVITS_STARTUP_MS)
      return
    const dir = file('tts/GPT-SoVITS')
    const python = join(dir, '.venv/bin/python')
    if (!await options.installed(python))
      return
    startedAt = options.now()
    options.launch({ python, cwd: dir, args: ['api_v2.py', '-a', '127.0.0.1', '-p', String(SOVITS_VOICE.port), '-c', file('tts/tts_infer.yaml')] })
  }

  return async (text, out) => {
    if (!await ok({ method: 'GET', url: `${base}/docs`, timeoutMs: 2000 })) {
      weights = false
      await start()
      return false
    }
    startedAt = undefined
    if (!weights) {
      const gpt = await ok({ method: 'GET', url: `${base}/set_gpt_weights?weights_path=${encodeURIComponent(file(SOVITS_VOICE.gpt))}`, timeoutMs: SOVITS_VOICE.timeoutMs })
      const vits = await ok({ method: 'GET', url: `${base}/set_sovits_weights?weights_path=${encodeURIComponent(file(SOVITS_VOICE.vits))}`, timeoutMs: SOVITS_VOICE.timeoutMs })
      weights = Boolean(gpt && vits)
      if (!weights)
        return false
    }
    const result = await ok({
      method: 'POST',
      url: `${base}/tts`,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        text_lang: SOVITS_VOICE.textLang,
        ref_audio_path: file(SOVITS_VOICE.ref),
        prompt_text: SOVITS_VOICE.prompt,
        prompt_lang: SOVITS_VOICE.promptLang,
        text_split_method: 'cut5',
        speed_factor: 1,
        top_k: 15,
        top_p: 1,
        temperature: 1,
        media_type: 'wav',
        streaming_mode: false,
      }),
      timeoutMs: SOVITS_VOICE.timeoutMs,
    })
    return result !== undefined && await save(out, result.body)
  }
}

/** Runs a program and gives its standard output, or `undefined` when it failed. */
export type RunProgram = (file: string, args: readonly string[]) => Promise<string | undefined>

/** The key of the login keychain. Only the names of the entry are on the command line. */
export function keychainKey(run: RunProgram): () => Promise<string | undefined> {
  return async () => {
    const out = await run('/usr/bin/security', ['find-generic-password', '-s', 'fish-audio', '-a', 'hammerspoon', '-w'])
    const key = out?.replace(/\s+$/, '')
    return key ? key : undefined
  }
}

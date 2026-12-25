/**
 * The Node side of `natsume-speech` (`docs/speech-helpers.md`): the recorder process, the one-shot
 * questions, and the files of the voiceprint. Nothing of what it gets is logged here.
 */
import type { ChildProcess } from 'node:child_process'
import type { RecorderProcess, SpawnRecorder } from './mic'
import type { VoiceprintDeps, VoiceprintFiles } from './voiceprint'

import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'

import { LineBuffer } from '../main/line-buffer'
import { isRecord } from './text'

/** A recorder that ignores SIGTERM is killed after this long: it would hold the microphone. */
const KILL_AFTER_MS = 2000
const LINE_BYTES = 65_536
const DEVICE_TIMEOUT_MS = 5000
const EMBED_TIMEOUT_MS = 60_000

function onLines(child: ChildProcess, line: (text: string) => void): void {
  const buffer = new LineBuffer(LINE_BYTES)
  child.stdout?.on('data', (chunk: Buffer) => {
    for (const event of buffer.push(chunk)) {
      if (event.kind === 'line')
        line(event.text)
    }
  })
}

function parsed(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : undefined
  }
  catch {
    return undefined
  }
}

function stopChild(child: ChildProcess): void {
  child.kill('SIGTERM')
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill('SIGKILL')
  }, KILL_AFTER_MS)
  timer.unref()
}

/** `binary` is the path of `natsume-speech`. */
export function createSpawnRecorder(binary: string): SpawnRecorder {
  return (args, events): RecorderProcess | undefined => {
    let child: ChildProcess
    try {
      child = spawn(binary, [...args], { stdio: ['pipe', 'pipe', 'ignore'] })
    }
    catch {
      return undefined
    }
    let told = false
    const exit = (code?: number | null): void => {
      if (told)
        return
      told = true
      events.exit({ startFailed: child.pid === undefined, code })
    }
    child.on('error', () => exit())
    // `close` comes after the last line was read, so an error line is not lost.
    child.on('close', code => exit(code))
    // A write to a process that just ended must not end the listen process.
    child.stdin?.on('error', () => {})
    onLines(child, events.line)
    return {
      send: (line) => {
        child.stdin?.write(`${line}\n`)
      },
      stop: () => stopChild(child),
    }
  }
}

/** The name of the default input device. */
export async function readDefaultInput(binary: string): Promise<string | undefined> {
  try {
    const { stdout } = await promisify(execFile)(binary, ['--device'], { timeout: DEVICE_TIMEOUT_MS })
    const device = parsed(stdout.trim())?.device
    return typeof device === 'string' ? device : undefined
  }
  catch {
    return undefined
  }
}

/** Runs `natsume-speech --voice-embed` once for all files. */
export function embedVoices(binary: string, model: string, files: readonly string[]): Promise<(number[] | null)[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ['--voice-embed', '--model', model], { stdio: ['pipe', 'pipe', 'ignore'] })
    const answers: (number[] | null)[] = []
    const timer = setTimeout(() => stopChild(child), EMBED_TIMEOUT_MS)
    child.on('error', () => {
      clearTimeout(timer)
      reject(new Error('声纹小程序起不来'))
    })
    child.on('close', () => {
      clearTimeout(timer)
      if (answers.length === files.length)
        resolve(answers)
      else
        reject(new Error('声纹小程序没算完'))
    })
    child.stdin.on('error', () => {})
    onLines(child, (text) => {
      const answer = parsed(text)
      if (!answer || answer.ready !== undefined)
        return
      const embedding = answer.embedding
      answers.push(Array.isArray(embedding) && embedding.every(value => typeof value === 'number') ? embedding as number[] : null)
    })
    child.stdin.end([...files.map(path => JSON.stringify({ path })), 'quit', ''].join('\n'))
  })
}

export const curlDownload: VoiceprintDeps['download'] = (url, destination) => {
  const child = spawn('/usr/bin/curl', ['-sSL', '--fail', '--max-time', '600', '-o', destination, url], { stdio: 'ignore' })
  const done = new Promise<boolean>((resolve) => {
    child.on('error', () => resolve(false))
    child.on('close', code => resolve(code === 0))
  })
  return { done, stop: () => stopChild(child) }
}

export const voiceprintFiles: VoiceprintFiles = {
  read: (path) => {
    try {
      return readFileSync(path, 'utf8')
    }
    catch {
      return undefined
    }
  },
  write: (path, text) => writeFileSync(path, text, { mode: 0o600 }),
  rename: (from, to) => renameSync(from, to),
  remove: path => rmSync(path, { force: true }),
  size: (path) => {
    try {
      return statSync(path).size
    }
    catch {
      return undefined
    }
  },
  sha256: (path) => {
    try {
      return createHash('sha256').update(readFileSync(path)).digest('hex')
    }
    catch {
      return undefined
    }
  },
  mkdir: (dir) => {
    mkdirSync(dir, { recursive: true })
  },
}

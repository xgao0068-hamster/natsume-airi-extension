/**
 * `natsume-listen/kws_spec.py` against the native recorder, with files in the place of the microphone
 * (`--file-input`). It needs a built `natsume-speech`: set `NATSUME_SPEECH_BIN` on a Mac. It is skipped
 * without it.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process'

import { spawn } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

const binary = process.env.NATSUME_SPEECH_BIN
const BLOCK = 1600

type Line = Record<string, unknown>

/** A 16 kHz mono 16-bit WAV. */
function wav(path: string, samples: Int16Array): string {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + samples.length * 2, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(32000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(samples.length * 2, 40)
  writeFileSync(path, Buffer.concat([header, Buffer.from(samples.buffer)]))
  return path
}

/** Blocks of 0.1 s, each filled with its number, so that the order can be read back. */
function numbered(from: number, count: number): Int16Array {
  const samples = new Int16Array(count * BLOCK)
  for (let block = 0; block < count; block++)
    samples.fill(from + block, block * BLOCK, (block + 1) * BLOCK)
  return samples
}

function read(path: string): { declared: number, samples: Int16Array, blocks: number[] } {
  const data = readFileSync(path)
  const samples = new Int16Array(data.buffer.slice(data.byteOffset + 44, data.byteOffset + data.length))
  const blocks: number[] = []
  for (let at = 0; at < samples.length; at += BLOCK)
    blocks.push(samples[at]!)
  return { declared: data.readUInt32LE(40) / 2, samples, blocks }
}

class Helper {
  private readonly child: ChildProcessWithoutNullStreams
  private readonly lines: Line[] = []
  private rest = ''
  private wake: () => void = () => {}

  constructor(folder: string) {
    this.child = spawn(binary!, ['--file-input', '--clip-dir', folder, '--wake', 'off', '--words', '夏目', '--model', folder])
    this.child.stdout.on('data', (chunk: Buffer) => {
      const parts = (this.rest + chunk.toString()).split('\n')
      this.rest = parts.pop()!
      this.lines.push(...parts.filter(part => part !== '').map(part => JSON.parse(part) as Line))
      this.wake()
    })
  }

  send(line: string): void {
    this.child.stdin.write(`${line}\n`)
  }

  /** The next line with this key. The lines before it are dropped. `undefined`: none came in time. */
  async next(key: string, timeoutMs = 5000): Promise<Line | undefined> {
    const end = Date.now() + timeoutMs
    for (;;) {
      while (this.lines.length > 0) {
        const line = this.lines.shift()!
        if (key in line)
          return line
      }
      if (Date.now() >= end)
        return undefined
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50)
        this.wake = () => {
          clearTimeout(timer)
          resolve()
        }
      })
    }
  }

  get running(): boolean {
    return this.child.exitCode === null
  }

  close(): void {
    this.send('quit')
    this.child.stdin.end()
  }
}

describe.skipIf(!binary || !existsSync(binary))('natsume-speech as the microphone process', () => {
  let folder = ''
  const helpers: Helper[] = []

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'natsume-speech-'))
  })
  afterEach(() => {
    for (const helper of helpers.splice(0))
      helper.close()
  })
  afterAll(() => rm(folder, { recursive: true, force: true }))

  const start = (): Helper => {
    const helper = new Helper(folder)
    helpers.push(helper)
    return helper
  }
  let feeds = 0
  const feed = (helper: Helper, samples: Int16Array): void =>
    helper.send(`feed ${wav(join(folder, `in-${++feeds}.wav`), samples)}`)

  it('comes up without the keyword model', async () => {
    const helper = start()
    feed(helper, numbered(1, 1))
    expect(await helper.next('ready')).toMatchObject({ wake: false })
  })

  it('writes the pre-roll and then every block, and ends on recend', async () => {
    const helper = start()
    feed(helper, numbered(1, 10))
    // A path with a space.
    const path = join(folder, 'a b.wav')
    helper.send(`rec key 0.3 10 ${path}`)
    feed(helper, numbered(11, 5))
    expect(await helper.next('rec')).toMatchObject({ rec: 'key', path, pre: 0.3 })
    helper.send('recend key')
    const end = (await helper.next('recEnd'))!
    expect(end).toMatchObject({ recEnd: 'key', why: '说完', cancelled: false })
    // Only the recording of the wake word has `streamEnd`.
    expect(end.streamEnd).toBeUndefined()
    const written = read(path)
    expect(written.declared).toBe(written.samples.length)
    expect(written.blocks).toEqual([8, 9, 10, 11, 12, 13, 14, 15])
    // Changed: the peak takes every sample, not every other one.
    expect(end.peak).toBeCloseTo(15 / 32768, 8)
  })

  it('writes one segment at a time, and leaves alone what another id asks', async () => {
    const helper = start()
    feed(helper, numbered(1, 5))
    helper.send(`rec chat 0 10 ${join(folder, 'c.wav')}`)
    feed(helper, numbered(6, 2))
    expect(await helper.next('rec')).toMatchObject({ rec: 'chat' })
    const next = join(folder, 'd.wav')
    helper.send(`rec key 0.3 10 ${next}`)
    const preempted = (await helper.next('recEnd'))!
    expect(preempted).toMatchObject({ recEnd: 'chat', why: '让给 key' })
    // Only its own blocks.
    expect(preempted.peak).toBeCloseTo(7 / 32768, 8)
    feed(helper, numbered(8, 1))
    expect(await helper.next('rec')).toMatchObject({ rec: 'key' })
    helper.send('recend chat')
    helper.send('reccancel key')
    expect(await helper.next('recEnd')).toMatchObject({ recEnd: 'key', cancelled: true })
    expect(existsSync(next)).toBe(false)
  })

  it('ends by itself at the longest length', async () => {
    const helper = start()
    helper.send(`rec short 0 0.3 ${join(folder, 's.wav')}`)
    feed(helper, numbered(1, 10))
    expect(await helper.next('recEnd')).toMatchObject({ recEnd: 'short', why: '太长' })
  })

  it('goes on recording when the keyword model cannot be loaded', async () => {
    const helper = start()
    helper.send('wake on')
    expect(await helper.next('wakeError')).toBeDefined()
    expect(helper.running).toBe(true)
    helper.send(`rec after 0 10 ${join(folder, 'e.wav')}`)
    feed(helper, numbered(1, 1))
    expect(await helper.next('rec')).toMatchObject({ rec: 'after' })
  })

  it('counts a louder block after the pre-roll in the peak', async () => {
    const helper = start()
    feed(helper, numbered(1, 2))
    const path = join(folder, 'peak.wav')
    helper.send(`rec peak 0.1 1 ${path}`)
    feed(helper, new Int16Array(10 * BLOCK).fill(-32768))
    expect(await helper.next('rec')).toMatchObject({ pre: 0.1 })
    // The lowest sample counts as 1.
    expect(await helper.next('recEnd')).toMatchObject({ recEnd: 'peak', peak: 1 })
    expect(Math.min(...read(path).samples.subarray(0, BLOCK))).toBeGreaterThan(-32768)
  })

  it('does not report a segment before the first audio, and cancels an empty one', async () => {
    const helper = start()
    const path = join(folder, 'cold.wav')
    helper.send(`rec cold 0 5 ${path}`)
    expect(await helper.next('rec', 400)).toBeUndefined()
    helper.send('recend cold')
    expect(await helper.next('recEnd')).toMatchObject({ cancelled: true })
    expect(existsSync(path)).toBe(false)
    helper.send(`rec retry 0 5 ${path}`)
    feed(helper, numbered(1, 1))
    expect(await helper.next('rec')).toMatchObject({ rec: 'retry' })
    helper.send('recend retry')
    expect(await helper.next('recEnd')).toMatchObject({ cancelled: false })
    expect(read(path).samples.length).toBeGreaterThan(0)
  })
})

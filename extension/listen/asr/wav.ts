/** The WAV files of the recorder: 16 kHz, mono, signed 16 bit. A file is read also while it is written. */
import { closeSync, openSync, readSync } from 'node:fs'

export const SAMPLE_RATE = 16000

/** The byte at which the sound starts. Nothing while the header is not complete. */
export function audioStart(head: Buffer): number | undefined {
  if (head.length < 12 || head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE')
    return undefined
  let at = 12
  while (at + 8 <= head.length) {
    const size = head.readUInt32LE(at + 4)
    if (head.toString('latin1', at, at + 4) === 'data')
      return at + 8
    at += 8 + size + (size % 2)
  }
  return undefined
}

export function samplesOf(pcm: Buffer): Float32Array {
  const samples = new Float32Array(Math.floor(pcm.length / 2))
  for (let index = 0; index < samples.length; index++)
    samples[index] = pcm.readInt16LE(index * 2) / 32768
  return samples
}

/** A complete WAV file of these samples. */
export function encodeWav(samples: Float32Array): Buffer {
  const bytes = samples.length * 2
  const out = Buffer.alloc(44 + bytes)
  out.write('RIFF', 0, 'latin1')
  out.writeUInt32LE(36 + bytes, 4)
  out.write('WAVEfmt ', 8, 'latin1')
  out.writeUInt32LE(16, 16)
  out.writeUInt16LE(1, 20)
  out.writeUInt16LE(1, 22)
  out.writeUInt32LE(SAMPLE_RATE, 24)
  out.writeUInt32LE(SAMPLE_RATE * 2, 28)
  out.writeUInt16LE(2, 32)
  out.writeUInt16LE(16, 34)
  out.write('data', 36, 'latin1')
  out.writeUInt32LE(bytes, 40)
  for (let index = 0; index < samples.length; index++)
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[index]!)) * 32767), 44 + index * 2)
  return out
}

/** The loudest of every second sample, as the recorder counts it (`kws.py`, `file_peak`). From 0 to 1. */
export function peakOf(pcm: Buffer): number {
  let peak = 0
  for (let at = 0; at + 2 <= pcm.length; at += 4)
    peak = Math.max(peak, Math.abs(pcm.readInt16LE(at)))
  return peak / 32768
}

/** The sound of a whole file. Nothing when it is not a WAV file of this kind. */
export function pcmOf(file: Buffer): Buffer | undefined {
  const start = audioStart(file)
  if (start === undefined || file.length < 36 || file.readUInt16LE(22) !== 1 || file.readUInt32LE(24) !== SAMPLE_RATE || file.readUInt16LE(34) !== 16)
    return undefined
  return file.subarray(start)
}

/** Reads the bytes of a file from an offset to its end. Nothing when it is not there. */
export type ReadFrom = (path: string, offset: number) => Buffer | undefined

export const readFrom: ReadFrom = (path, offset) => {
  let file: number
  try {
    file = openSync(path, 'r')
  }
  catch {
    return undefined
  }
  try {
    const chunks: Buffer[] = []
    let at = offset
    for (;;) {
      const chunk = Buffer.alloc(65536)
      const read = readSync(file, chunk, 0, chunk.length, at)
      if (read === 0)
        break
      chunks.push(chunk.subarray(0, read))
      at += read
    }
    return Buffer.concat(chunks)
  }
  finally {
    closeSync(file)
  }
}

/** Gives the sound that a growing recording got since the last call, in whole samples. */
export function tailOf(path: string, read: ReadFrom = readFrom): () => Buffer {
  let position: number | undefined
  let odd = Buffer.alloc(0)
  return () => {
    if (position === undefined) {
      const head = read(path, 0)
      position = head && audioStart(head.subarray(0, 4096))
      if (position === undefined)
        return Buffer.alloc(0)
    }
    const added = read(path, position) ?? Buffer.alloc(0)
    position += added.length
    const data = Buffer.concat([odd, added])
    const whole = data.length - (data.length % 2)
    odd = Buffer.from(data.subarray(whole))
    return data.subarray(0, whole)
  }
}

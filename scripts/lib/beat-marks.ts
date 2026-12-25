/**
 * The six numbers that `beats.swift` gives for each short piece of sound beside its loudness, computed here in
 * the same way for the gauge and the specs. They say where something begins: in the low end (the kick), above
 * it (the body of a drum, a bass), in the middle, and at the top (hats, claps), and in the notes of the bass,
 * with how far these notes changed. The tracker of the beat uses them to tell the beat from the middle between
 * two beats.
 */

const SIZE = 4096
/** The bands, from and to, in hertz: kick, body, middle, top. */
const BANDS: ReadonlyArray<readonly [number, number]> = [[30, 150], [150, 400], [400, 1500], [5000, 16000]]
/** The notes of the bass are read in this range, in hertz. */
const BASS: readonly [number, number] = [40, 250]
/** The notes are compared with those this many pieces ago. */
const NOTE_LAG = 3
/** The notes of this many pieces are set against those of as many before. */
const TURN_SPAN = 12
/** Each sound is read as if its usual loudness were this one, so that a quiet song marks as much as a loud one. */
const LEVEL = 0.15
/** A sound that is quieter than this is not raised further: what is left of it is mostly noise. */
const QUIETEST = 0.008
/** The usual loudness is that of about the last this many pieces, half a minute. */
const USUAL_PIECES = 1400

const hann = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / SIZE))

/** The Fourier transform in place. The length is a power of two. */
function transform(real: Float64Array, imag: Float64Array): void {
  const length = real.length
  for (let i = 1, j = 0; i < length; i++) {
    let bit = length >> 1
    for (; j & bit; bit >>= 1)
      j ^= bit
    j ^= bit
    if (i < j) {
      const r = real[i]!
      real[i] = real[j]!
      real[j] = r
      const m = imag[i]!
      imag[i] = imag[j]!
      imag[j] = m
    }
  }
  for (let size = 2; size <= length; size *= 2) {
    const angle = -2 * Math.PI / size
    const stepReal = Math.cos(angle)
    const stepImag = Math.sin(angle)
    for (let start = 0; start < length; start += size) {
      let turnReal = 1
      let turnImag = 0
      for (let k = 0; k < size / 2; k++) {
        const a = start + k
        const b = a + size / 2
        const r = real[b]! * turnReal - imag[b]! * turnImag
        const m = real[b]! * turnImag + imag[b]! * turnReal
        real[b] = real[a]! - r
        imag[b] = imag[a]! - m
        real[a]! += r
        imag[a]! += m
        const next = turnReal * stepReal - turnImag * stepImag
        turnImag = turnReal * stepImag + turnImag * stepReal
        turnReal = next
      }
    }
  }
}

/** The pitch class of a frequency, 0 to 11. */
const noteOf = (hz: number): number => ((Math.round(12 * Math.log2(hz / 440)) % 12) + 12) % 12

/** Takes the pieces of a sound one after the other, and gives the six numbers of each. */
export function createMarks(sampleRate: number): (piece: ArrayLike<number>) => number[] {
  const recent = new Float64Array(SIZE)
  const real = new Float64Array(SIZE)
  const imag = new Float64Array(SIZE)
  const bin = (hz: number): number => Math.ceil(hz * SIZE / sampleRate)
  let before: Float64Array | undefined
  let usual = 0
  let pieces = 0
  const notes: number[][] = []
  const logs: number[][] = []

  return (piece) => {
    recent.copyWithin(0, piece.length)
    recent.set(piece, SIZE - piece.length)
    let power = 0
    for (let i = 0; i < piece.length; i++)
      power += piece[i]! * piece[i]!
    pieces = Math.min(pieces + 1, USUAL_PIECES)
    usual += (Math.sqrt(power / piece.length) - usual) / pieces
    const gain = LEVEL / Math.max(QUIETEST, usual)
    for (let i = 0; i < SIZE; i++) {
      real[i] = recent[i]! * hann[i]!
      imag[i] = 0
    }
    transform(real, imag)
    // A sine of full scale comes out near 1.
    const size = new Float64Array(SIZE / 2)
    for (let i = 0; i < SIZE / 2; i++)
      size[i] = Math.hypot(real[i]!, imag[i]!) * 4 / SIZE * gain
    const log = size.map(value => Math.log1p(100 * value))

    const marks = BANDS.map(([from, to]) => {
      let rise = 0
      for (let i = bin(from); i < bin(to); i++)
        rise += before ? Math.max(0, log[i]! - before[i]!) : 0
      return rise / (bin(to) - bin(from))
    })
    before = log

    const note = Array.from<number>({ length: 12 }).fill(0)
    for (let i = bin(BASS[0]); i < bin(BASS[1]); i++)
      note[noteOf(i * sampleRate / SIZE)]! += size[i]!
    const compressed = note.map(value => Math.log1p(30 * value))
    const earlier = logs.at(-NOTE_LAG)
    marks.push(earlier ? compressed.reduce((sum, value, k) => sum + Math.max(0, value - earlier[k]!), 0) : 0)
    notes.push(note)
    logs.push(compressed)

    const sum = (from: number): number[] => {
      const total = Array.from<number>({ length: 12 }).fill(0)
      for (const item of notes.slice(from, from + TURN_SPAN)) {
        for (let k = 0; k < 12; k++)
          total[k]! += item[k]!
      }
      const norm = Math.hypot(...total) || 1
      return total.map(value => value / norm)
    }
    let turn = 0
    if (notes.length >= 2 * TURN_SPAN) {
      const old = sum(0)
      const now = sum(TURN_SPAN)
      const alike = old.reduce((total, value, k) => total + value * now[k]!, 0)
      turn = alike > 0 ? Math.max(0, 1 - alike) : 0
      notes.shift()
      logs.shift()
    }
    marks.push(turn)

    return marks.map(value => Math.round(value * 100_000) / 100_000)
  }
}

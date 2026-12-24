/** Reads a texture of a model as plain pixels, for the tests that look at her own art. */
import type { Pixels } from '../hair-paint'

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'

/** The pictures of a texture, a quarter as wide and as high: the size that the stage reads. */
export function readTexture(url: URL): Pixels {
  const file = readFileSync(fileURLToPath(url))
  const width = file.readUInt32BE(16)
  const height = file.readUInt32BE(20)
  // 8 bits for each of red, green, blue, and alpha, and no interlace.
  if (file[24] !== 8 || file[25] !== 6 || file[28] !== 0)
    throw new Error(`not an 8 bit RGBA picture: ${url.pathname}`)
  const parts: Buffer[] = []
  for (let at = 8; at < file.length;) {
    const length = file.readUInt32BE(at)
    if (file.toString('latin1', at + 4, at + 8) === 'IDAT')
      parts.push(file.subarray(at + 8, at + 8 + length))
    at += length + 12
  }
  const raw = inflateSync(Buffer.concat(parts))
  const stride = width * 4
  const shrink = Math.max(1, Math.round(width / 1024))
  const small = { width: width / shrink, height: height / shrink }
  const sums = new Float64Array(small.width * small.height * 4)
  let above = new Uint8Array(stride)
  let line = new Uint8Array(stride)
  for (let row = 0; row < height; row += 1) {
    const filter = raw[row * (stride + 1)]!
    for (let i = 0; i < stride; i += 1) {
      const left = i >= 4 ? line[i - 4]! : 0
      const up = above[i]!
      const corner = i >= 4 ? above[i - 4]! : 0
      let guess = 0
      if (filter === 1) {
        guess = left
      }
      else if (filter === 2) {
        guess = up
      }
      else if (filter === 3) {
        guess = (left + up) >> 1
      }
      else if (filter === 4) {
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)]
        guess = a <= b && a <= c ? left : b <= c ? up : corner
      }
      line[i] = raw[row * (stride + 1) + 1 + i]! + guess
    }
    for (let column = 0; column < width; column += 1) {
      const to = (Math.floor(row / shrink) * small.width + Math.floor(column / shrink)) * 4
      const alpha = line[column * 4 + 3]!
      for (let channel = 0; channel < 3; channel += 1)
        sums[to + channel]! += line[column * 4 + channel]! * alpha
      sums[to + 3]! += alpha
    }
    ;[above, line] = [line, above]
  }
  const data = new Uint8ClampedArray(sums.length)
  for (let at = 0; at < sums.length; at += 4) {
    const alpha = sums[at + 3]!
    for (let channel = 0; channel < 3; channel += 1)
      data[at + channel] = alpha > 0 ? sums[at + channel]! / alpha : 0
    data[at + 3] = alpha / (shrink * shrink)
  }
  return { ...small, data }
}

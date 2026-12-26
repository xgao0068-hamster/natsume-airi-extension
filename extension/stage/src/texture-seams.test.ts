import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

import { readTexture } from './fixtures/read-png'

it('keeps the standing bow, shoe straps and skirt opaque across atlas cuts', { timeout: 30_000 }, () => {
  const front = new URL('../models/natsume/standing/00_front/natsume_front.model3.json', import.meta.url)
  const paths: string[] = JSON.parse(readFileSync(front, 'utf8')).FileReferences.Textures
  const pages = paths.map(path => readTexture(new URL(path, front)))
  // Probe both sides of the bow and the underlapping pieces of the shoes and skirt.
  // Coordinates are in the 1024-wide measurement image, independent of the PNG resolution.
  for (const [label, page, x, y] of [
    ['left bow edge', 0, 451, 1010],
    ['right bow edge', 0, 487, 1010],
    ['left bow tail', 1, 978, 163],
    ['right bow tail', 1, 1005, 187],
    ['left shoe', 1, 990, 333],
    ['right shoe', 1, 763, 341],
    ['skirt', 1, 850, 272],
  ] as const) {
    const image = pages[page]
    expect(image.data[(y * image.width + x) * 4 + 3], label).toBeGreaterThan(240)
  }
})

import { closeSync, openSync, readdirSync, readSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, it } from 'vitest'

import budget from './fixtures/model-budget.json'

const root = fileURLToPath(new URL('../models/natsume/', import.meta.url))

function header(path: string, length: number): Buffer {
  const fd = openSync(join(root, path), 'r')
  try {
    const bytes = Buffer.alloc(length)
    if (readSync(fd, bytes, 0, length, 0) !== length)
      throw new Error(`Short header: ${path}`)
    return bytes
  }
  finally {
    closeSync(fd)
  }
}

function overages(path: string, bytes: Buffer): string[] {
  const check = (name: string, value: number, limit: number) =>
    value > limit ? [`${path}: ${name} ${value} > ${limit} (+${value - limit})`] : []

  if (path.endsWith('.png')) {
    if (bytes.toString('hex', 0, 8) !== '89504e470d0a1a0a' || bytes.toString('ascii', 12, 16) !== 'IHDR')
      throw new Error(`Invalid PNG header: ${path}`)
    return [
      ...check('width', bytes.readUInt32BE(16), budget.texture.width),
      ...check('height', bytes.readUInt32BE(20), budget.texture.height),
    ]
  }

  // Little-endian MOC3 v5. The first section holds counts. Each vertex has two UV coordinates.
  if (bytes.toString('ascii', 0, 4) !== 'MOC3' || bytes[4] !== 5 || bytes[5] !== 0)
    throw new Error(`Unsupported moc header: ${path}`)
  const counts = bytes.readUInt32LE(64)
  const meshes = bytes.readUInt32LE(counts + 4 * 4)
  const vertices = bytes.readUInt32LE(counts + 15 * 4) / 2
  if (!meshes || !vertices || !Number.isInteger(vertices))
    throw new Error(`Invalid mesh counts: ${path}`)
  const limit = budget.models[dirname(path) as keyof typeof budget.models]
  if (!limit)
    return [`${path}: missing model budget`]
  return [...check('meshes', meshes, limit.meshes), ...check('vertices', vertices, limit.vertices)]
}

it('keeps every model and texture within its budget', () => {
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).map(path => path.split(sep).join('/'))
  const models = files.filter(path => path.endsWith('.moc3'))
  const textures = files.filter(path => path.endsWith('.png'))
  expect(models.map(path => dirname(path)).sort()).toEqual(Object.keys(budget.models).sort())
  expect(textures.length).toBeGreaterThanOrEqual(models.length)
  expect([
    ...models.flatMap(path => overages(path, header(path, 4096))),
    ...textures.flatMap(path => overages(path, header(path, 24))),
  ]).toEqual([])
})

it('names the file and excess when a replacement texture is too large', () => {
  const path = 'wave/00_front/replacement.png'
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000000000000000', 'hex')
  png.writeUInt32BE(budget.texture.width + 1, 16)
  png.writeUInt32BE(budget.texture.height + 2, 20)
  expect(overages(path, png)).toEqual([
    `${path}: width ${budget.texture.width + 1} > ${budget.texture.width} (+1)`,
    `${path}: height ${budget.texture.height + 2} > ${budget.texture.height} (+2)`,
  ])
})

it('counts meshes and pairs of UV coordinates from the moc count table', () => {
  const path = 'wave/00_front/replacement.moc3'
  const limit = budget.models['wave/00_front']
  const moc = Buffer.alloc(192)
  moc.write('MOC3')
  moc[4] = 5
  moc.writeUInt32LE(128, 64)
  moc.writeUInt32LE(limit.meshes + 1, 144)
  moc.writeUInt32LE((limit.vertices + 3) * 2, 188)
  expect(overages(path, moc)).toEqual([
    `${path}: meshes ${limit.meshes + 1} > ${limit.meshes} (+1)`,
    `${path}: vertices ${limit.vertices + 3} > ${limit.vertices} (+3)`,
  ])
})

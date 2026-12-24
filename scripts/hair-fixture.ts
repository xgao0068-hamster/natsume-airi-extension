/**
 * Makes `extension/stage/src/fixtures/hair/<pose>.bin.gz`, which `hair-models.test.ts` reads: the points of the
 * hair of a model, and of the meshes that painted clothes go with, at the default parameters. Run it again when
 * the moc3 of a pose changes.
 *
 *   npx tsx scripts/hair-fixture.ts <pose> <path of live2dcubismcore.min.js>
 *
 * The Live2D Cubism Core is not in this repository. Get it from Live2D, keep it outside, and delete it after.
 */

import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'

// The three poses of the air are cut into tiles with names of their own: `_dress_`, `_lining_`, and `_hair_`.
const MESHES = /^ArtMesh(?:Headwear\d*|Face|Bottomwear\w*|(?:Front|Back)Hair\w*|_(?:dress|lining|hair)_\w+)$/
const HAIR = /^ArtMesh(?:(?:Front|Back)Hair|_hair_)/

const [pose, corePath] = process.argv.slice(2)
if (!pose || !corePath)
  throw new Error('用法：npx tsx scripts/hair-fixture.ts <姿势> <live2dcubismcore.min.js 的路径>')

const stage = join(dirname(fileURLToPath(import.meta.url)), '..', 'extension', 'stage')
const models = join(stage, 'models', 'natsume')
// The Core is a script for a page: it declares a variable and exports nothing.
// Under Node it asks for `require`, which a module does not have.
// eslint-disable-next-line no-new-func
const load = new Function('require', '__dirname', `${readFileSync(resolve(corePath), 'utf8')}\nreturn Live2DCubismCore`)
const core = load(createRequire(import.meta.url), dirname(resolve(corePath))) as any
// It gets ready on its own, a little after it is read.
await new Promise(ready => setTimeout(ready, 500))

const manifest = JSON.parse(readFileSync(join(models, pose, 'multi-angle-switch.json'), 'utf8')) as { angles: Array<{ model3: string }> }
const modelPath = join(models, pose, manifest.angles[0]!.model3)
const references = (JSON.parse(readFileSync(modelPath, 'utf8')) as { FileReferences: { Moc: string, Textures: string[] } }).FileReferences
const moc = readFileSync(join(dirname(modelPath), references.Moc))
const model = core.Model.fromMoc(core.Moc.fromArrayBuffer(moc.buffer.slice(moc.byteOffset, moc.byteOffset + moc.byteLength)))
model.update()

const { drawables } = model
const wanted: number[] = Array.from({ length: drawables.count as number }, (_, i) => i)
  .filter(i => MESHES.test(drawables.ids[i] as string))
const hair = (i: number): boolean => HAIR.test(drawables.ids[i] as string)
const folder = dirname(manifest.angles[0]!.model3)
const header = Buffer.from(JSON.stringify({
  textures: references.Textures.map(texture => `${pose}/${folder}/${texture}`),
  meshes: wanted.map(i => ({
    id: drawables.ids[i] as string,
    points: drawables.vertexCounts[i] as number,
    indices: hair(i) ? drawables.indexCounts[i] as number : 0,
    texture: drawables.textureIndices[i] as number,
    opacity: Math.round((drawables.opacities[i] as number) * 1000) / 1000,
  })),
}))

/** Each number as the step from the one `back` places before. */
function steps(values: readonly number[], back: number): Buffer {
  const out = Buffer.alloc(values.length * 2)
  values.forEach((value, i) => out.writeUInt16LE((value - (i >= back ? values[i - back]! : 0)) & 0xFFFF, i * 2))
  return out
}

const positions = wanted.flatMap(i => Array.from(drawables.vertexPositions[i] as Float32Array, value => Math.round(value * 2048) & 0xFFFF))
const uvs = wanted.filter(hair).flatMap(i => Array.from(drawables.vertexUvs[i] as Float32Array, value => Math.round(value * 4096)))
// The Core gives its triangles in the other order than the library that draws them.
const triangles = wanted.filter(hair).flatMap((i) => {
  const indices = drawables.indices[i] as Uint16Array
  return Array.from({ length: indices.length }, (_, at) => indices[at - at % 3 + 2 - at % 3]!)
})

const length = Buffer.alloc(4)
length.writeUInt32LE(header.length)
const out = join(stage, 'src', 'fixtures', 'hair', `${pose}.bin.gz`)
writeFileSync(out, gzipSync(Buffer.concat([length, header, steps(positions, 2), steps(uvs, 2), steps(triangles, 1)]), { level: 9 }))
console.info(out)

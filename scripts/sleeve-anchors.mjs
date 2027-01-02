// npx tsx scripts/sleeve-anchors.mjs <path to live2dcubismcore.min.js>
// Refresh just the sleeve section of pose-anchors.json. Supply the Core separately, as for hair-fixture.ts.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { readTexture } from '../extension/stage/src/fixtures/read-png.ts'
import { measureSleeves } from '../extension/stage/src/sleeves.ts'

if (!process.argv[2])
  throw new Error('Usage: npx tsx scripts/sleeve-anchors.mjs <path to live2dcubismcore.min.js>')

const path = resolve(process.argv[2])
// The Core exposes a global in a browser and needs require under Node.
// eslint-disable-next-line no-new-func
const load = new Function('require', '__dirname', `${readFileSync(path, 'utf8')}\nreturn Live2DCubismCore`)
const core = load(createRequire(import.meta.url), dirname(path))
await new Promise(ready => setTimeout(ready, 500))

// Intersect each textured triangle with a transverse line. Only the blue
// sleeve counts, not lace, skin, transparent gutters or a folded forearm.
function section(triangles, y, slope = 0) {
  const blue = new Set()
  for (const { points, image } of triangles) {
    const cuts = []
    for (let i = 0; i < 3; i++) {
      const a = points[i]
      const b = points[(i + 1) % 3]
      const p = a[1] - slope * a[0] - y
      const q = b[1] - slope * b[0] - y
      if ((p > 0) !== (q > 0))
        cuts.push(a.map((v, j) => v + (b[j] - v) * p / (p - q)))
    }
    if (!cuts.length)
      continue
    const [a, b] = cuts.sort((p, q) => p[0] - q[0])
    for (let x = Math.ceil(a[0]); x < b[0]; x++) {
      const t = (x - a[0]) / (b[0] - a[0])
      const u = Math.floor(a[2] + (b[2] - a[2]) * t)
      const v = Math.floor(a[3] + (b[3] - a[3]) * t)
      const i = 4 * (v * image.width + u)
      const rgba = image.data
      if (rgba[i + 3] >= 128 && rgba[i + 2] > rgba[i] + 5 && rgba[i] < 140)
        blue.add(x)
    }
  }
  const runs = []
  for (const x of [...blue].sort((a, b) => a - b)) {
    // Bridge up to two atlas texels at a crease.
    if (!runs.length || x - runs.at(-1)[1] > 4)
      runs.push([x, x])
    else
      runs.at(-1)[1] = x
  }
  return runs.sort(([a, b], [c, d]) => (d - c) - (b - a))[0]
}

function sample(model, pose, textures) {
  const d = model.drawables
  const { CanvasOriginX: tx, CanvasOriginY: ty, PixelsPerUnit: scale } = model.canvasinfo
  const ids = Array.from(d.ids)
  // Include the existing fullness of the resting sleeve before measuring it.
  const layer = measureSleeves({ getDrawableVertices: i => d.vertexPositions[i] }, ids, pose)
    ?.({ a: scale, b: 0, c: 0, d: -scale, tx, ty })
  function arm(side, letter) {
    // A separate puff over an elbow, one cutout, or a whole tiled arm.
    // The far-side fragment has no puff mesh of its own.
    const part = 'ArtMeshHandwear' + letter
    const split = ids.includes(part + '8')
    const meshes = ids.filter(id => id === part + (split ? '8' : '2') || id.startsWith('ArtMesh_' + side + '_'))
    if (!meshes.length)
      return
    const triangles = []
    let top = Infinity
    let bottom = -Infinity
    let peak = 0
    let fullest
    for (const id of split ? [...meshes, part + '7'] : meshes) {
      const i = ids.indexOf(id)
      const image = textures[d.textureIndices[i]]
      const move = layer?.(i)
      const points = Array.from({ length: d.vertexCounts[i] }, (_, v) => {
        const x = tx + d.vertexPositions[i][2 * v] * scale
        const y = ty - d.vertexPositions[i][2 * v + 1] * scale
        const p = move?.({ x, y }, v) ?? { x, y }
        if (Math.abs(p.x - x) > peak) {
          peak = Math.abs(p.x - x)
          fullest = y
        }
        top = Math.min(top, y)
        bottom = Math.max(bottom, y)
        return [p.x, p.y, image.width * d.vertexUvs[i][2 * v], image.height * (1 - d.vertexUvs[i][2 * v + 1])]
      })
      const indices = d.indices[i]
      for (let j = 0; j < indices.length; j += 3)
        triangles.push({ image, points: [points[indices[j]], points[indices[j + 1]], points[indices[j + 2]]] })
    }
    const whole = meshes.length > 1 || !ids.includes('ArtMeshHandwearL2') || !ids.includes('ArtMeshHandwearR2')
    if (!whole) {
      // Ignore padding at the tip of the shoulder and the elbow.
      while (top < bottom && !section(triangles, top))
        top++
      while (bottom > top && !section(triangles, bottom))
        bottom--
      if (top >= bottom)
        throw new Error('No blue sleeve on ' + meshes)
    }
    // A separate upper sleeve ends at the elbow. A whole sleeve also
    // includes the shorter folded forearm. Estimate its axis from the
    // centres above and below the section, then sample perpendicular to it.
    const y = fullest ?? top + (bottom - top) / (whole ? 3 : 2)
    const across = (at, slope) => {
      const run = section(triangles, at, slope)
      if (!run || run[0] === run[1])
        throw new Error('Cannot measure the sleeve on ' + meshes)
      return run
    }
    const middle = at => across(at).reduce((a, b) => a + b) / 2
    const half = (y - top) / 2
    const slope = whole ? (middle(y - half) - middle(y + half)) / (2 * half) : 0
    const intercept = y - slope * middle(y)
    const edges = across(intercept, slope).map(x => [x, Math.round(intercept + slope * x)])
    return { meshes, edges }
  }
  return { left: arm('left', 'R'), right: arm('right', 'L') }
}

const root = fileURLToPath(new URL('../extension/stage/models/natsume', import.meta.url))
const target = root + '/pose-anchors.json'
const anchors = JSON.parse(readFileSync(target, 'utf8'))
anchors.sleeves = {}
for (const pose of ['standing', 'sit', 'carry', 'toss_up']) {
  const folder = root + '/' + pose
  const { angles } = JSON.parse(readFileSync(folder + '/multi-angle-switch.json', 'utf8'))
  for (const { model3 } of angles) {
    const file = folder + '/' + model3
    const { Moc, Textures } = JSON.parse(readFileSync(file, 'utf8')).FileReferences
    const moc = readFileSync(resolve(dirname(file), Moc))
    const images = Textures.map(t => resolve(dirname(file), t))
    const hash = createHash('sha256').update(moc)
    const textures = images.map(image => {
      hash.update(readFileSync(image))
      return readTexture(pathToFileURL(image), Infinity)
    })
    const source = core.Moc.fromArrayBuffer(Uint8Array.from(moc).buffer)
    const model = core.Model.fromMoc(source)
    model.update()
    const sections = sample(model, pose, textures)
    // A change to either the art or its recorded edges requires a new measurement.
    hash.update(JSON.stringify(sections))
    anchors.sleeves[pose + '/' + model3] = { sha256: hash.digest('hex'), ...sections }
    model.release()
    source._release()
  }
}
writeFileSync(target, JSON.stringify(anchors, null, 2) + '\n')

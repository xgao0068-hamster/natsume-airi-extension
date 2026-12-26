// Run with tsx scripts/shift-fixture.ts <path to live2dcubismcore.min.js>.
// Record the front meshes at rest and with each relevant control at its
// limits. Keep the proprietary Core out of both the fixture and CI.
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

const path = resolve(process.argv[2]!)
const load = new Function('require', '__dirname', `${readFileSync(path, 'utf8')}\nreturn Live2DCubismCore`)
const core = load(createRequire(import.meta.url), dirname(path))
await new Promise(ready => setTimeout(ready, 500))

function sample(pose: 'standing' | 'sit') {
  const folder = `extension/stage/models/natsume/${pose}`
  const front = JSON.parse(readFileSync(`${folder}/multi-angle-switch.json`, 'utf8')).angles[0].model3
  const file = `${folder}/${front}`
  const moc = readFileSync(`${dirname(file)}/${JSON.parse(readFileSync(file, 'utf8')).FileReferences.Moc}`)
  const model = core.Model.fromMoc(core.Moc.fromArrayBuffer(Uint8Array.from(moc).buffer))
  const { parameters, drawables } = model
  model.update()

  // Long axes of both shins, then transverse axes at the belt, lower and
  // upper bodice, and cheeks. Select once, then follow those exact vertices.
  const seated = pose === 'sit'
  function vertex(id: string, x: number, y: number) {
    const vertices: Float32Array = drawables.vertexPositions[drawables.ids.indexOf('ArtMesh' + id)]
    let at = 0
    const distance = (i: number) => Math.hypot(vertices[i]! - x, vertices[i + 1]! - y)
    for (let i = 2; i < vertices.length; i += 2) {
      if (distance(i) < distance(at))
        at = i
    }
    return () => [vertices[at]!, -vertices[at + 1]!]
  }
  const across = (id: string, y: number, half: number, right = id) => [vertex(id, -half, y), vertex(right, half, y)]
  const points = [
    ...[0.05, -0.04].flatMap((x, i) => [-0.54, seated ? -0.36 : -0.45].map(y => vertex(i ? 'LegwearR' : 'LegwearL', x, y))),
    ...across('Bottomwear', seated ? -0.087 : -0.078, 0.07),
    ...seated ? across('TopwearL', -0.068, 0.09, 'TopwearR') : across('Topwear', -0.032, 0.045),
    ...seated ? across('Topwear', 0.025, 0.09, 'Topwear2') : across('Topwear', 0.023, 0.045),
    ...across('Face', seated ? 0.20 : 0.24, 0.15),
  ]
  const read = () => points.flatMap(point => point().map(n => Math.round(n * 1e6)))
  const rest = read()
  const samples = []
  for (const id of ['ParamAngleX', 'ParamAngleY', 'ParamAngleZ', 'ParamBodyAngleX', 'ParamBodyAngleY', 'ParamBodyAngleZ', 'ParamWeightShift', 'ParamBodyLean', 'ParamBreath']) {
    const i = parameters.ids.indexOf(id)
    if (i < 0)
      continue
    for (const value of [parameters.minimumValues[i], parameters.maximumValues[i]]) {
      if (!value)
        continue
      parameters.values.set(parameters.defaultValues)
      parameters.values[i] = value
      model.update()
      samples.push({ id, value, delta: read().map((n, j) => n - rest[j]!) })
    }
  }
  return { rest, samples }
}

writeFileSync('extension/stage/src/fixtures/shift.json', JSON.stringify({ standing: sample('standing'), sit: sample('sit') }).replaceAll('{"id"', '\n{"id"') + '\n')

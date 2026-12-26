// Export the boundary edges only. Shared triangle edges lie inside the same UV island.
const { readFileSync } = require('node:fs')
const { dirname, resolve } = require('node:path')

function outline(uv, indices) {
  const edges = new Map()
  for (let i = 0; i < indices.length; i++) {
    const a = indices[i]
    const b = indices[i % 3 === 2 ? i - 2 : i + 1]
    const key = Math.min(a, b) * 65536 + Math.max(a, b)
    if (!edges.delete(key))
      edges.set(key, [uv[2 * a], 1 - uv[2 * a + 1], uv[2 * b], 1 - uv[2 * b + 1]])
  }
  return [...edges.values()]
}

// The Core is supplied separately, as for hair-fixture.ts. Keep its diagnostics off stdout.
console.log = console.error
const [script, ...models] = process.argv.slice(2)
const core = new Function('require', '__dirname', `${readFileSync(script, 'utf8')}\nreturn Live2DCubismCore`)(require, dirname(resolve(script)))

setTimeout(() => {
  for (const path of models) {
    const refs = JSON.parse(readFileSync(path, 'utf8')).FileReferences
    const bytes = readFileSync(resolve(dirname(path), refs.Moc))
    const moc = core.Moc.fromArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
    const model = core.Model.fromMoc(moc)
    model.update()
    const d = model.drawables
    const canvas = model.canvasinfo
    const meshes = []
    for (let i = 0; i < d.count; i++) {
      const uv = d.vertexUvs[i]
      const vertices = d.vertexPositions[i]
      // Only translate between pieces when every vertex agrees on the same pixel offset within a quarter texel.
      const offset = [0, 0]
      let aligned = true
      for (let j = 0; j < uv.length; j++) {
        const delta = j % 2
          ? (1 - uv[j]) * 4096 - canvas.CanvasOriginY + vertices[j] * canvas.PixelsPerUnit
          : uv[j] * 4096 - canvas.CanvasOriginX - vertices[j] * canvas.PixelsPerUnit
        if (j < 2)
          offset[j] = Math.round(delta)
        if (Math.abs(delta - offset[j % 2]) > 0.25)
          aligned = false
      }
      meshes.push({
        texture: d.textureIndices[i],
        order: d.renderOrders[i],
        offset: aligned && d.opacities[i] > 0 ? offset : null,
        edges: outline(uv, d.indices[i]),
      })
    }
    const files = refs.Textures.map(file => resolve(dirname(path), file))
    process.stdout.write(JSON.stringify({ files, meshes }) + '\n')
    model.release()
    moc._release()
  }
}, 500)

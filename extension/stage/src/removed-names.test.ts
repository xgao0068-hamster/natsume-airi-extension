import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

// What was taken out on purpose (PRO-1687). Each name is written in two parts, so that a search of the repository
// for it finds nothing, this file included.
const GONE = [
  ['Cross', 'fader'],
  ['opacity-', 'filter'],
  ['Opacity', 'Filter'],
  ['crossfade', 'Duration'],
  ['airFade', 'Ms'],
  ['walkFade', 'Ms'],
  ['QUICK_CROSS', 'FADE_MS'],
  ['AIR_FADE', '_MS'],
  ['SWAP_FADE', '_MS'],
  ['WALK_VIEW.fade', 'Ms'],
  ['Change', 'Role'],
  ['isMultiAngle', 'ManifestSource'],
  ['keepTurn', 'Models'],
  ['keep', 'Standing'],
  ['keep', 'Textures'],
].map(parts => parts.join(''))

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/** The code and the documents under a folder of the repository. */
function filesUnder(folder: string): string[] {
  return readdirSync(join(ROOT, folder), { withFileTypes: true }).flatMap((entry) => {
    const path = `${folder}/${entry.name}`
    if (entry.isDirectory())
      return ['node_modules', 'models', 'dist'].includes(entry.name) ? [] : filesUnder(path)
    return /\.(?:ts|js|cjs|mjs|md|html)$/.test(entry.name) ? [path] : []
  })
}

describe('what was taken out (PRO-1687)', () => {
  const files = ['extension', 'docs', 'scripts'].flatMap(filesUnder)

  it('is named nowhere', () => {
    expect(files).toContain('extension/stage/src/stage-scene.ts')
    const found = files.flatMap((path) => {
      const text = readFileSync(join(ROOT, path), 'utf8')
      return GONE.filter(name => text.includes(name)).map(name => `${path}: ${name}`)
    })
    expect(found).toEqual([])
  })

  it('leaves the marks of Pixi alone: no code of the stage writes or reads when a texture was drawn', () => {
    const mark = new RegExp(`\\.${'touch'}ed\\b`)
    const found = files.filter(path => path.startsWith('extension/stage/') && mark.test(readFileSync(join(ROOT, path), 'utf8')))
    expect(found).toEqual([])
  })
})

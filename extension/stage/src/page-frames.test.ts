/**
 * The page makes no frames of its own. The stage draws at its own rate (`frame-rate.ts`), and anything else that
 * changes the page at every refresh makes the whole window be composited that often, over both canvases.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const stage = join(dirname(fileURLToPath(import.meta.url)), '..')
const css = readFileSync(join(stage, 'stage.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const sources = readdirSync(join(stage, 'src'))
  .filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))
  .map(name => ({ name, text: readFileSync(join(stage, 'src', name), 'utf8') }))

/** How often each file matches `pattern`, for the files that do. */
function uses(pattern: RegExp): Record<string, number> {
  return Object.fromEntries(sources
    .map(({ name, text }) => [name, text.match(pattern)?.length ?? 0] as const)
    .filter(([, count]) => count > 0))
}

describe('the frames of the page', () => {
  it('have no animation without end in the style sheet', () => {
    expect(css).not.toMatch(/\binfinite\b/)
  })

  it('are asked for in these places only', () => {
    // A new place must end by itself, or go through the frame loop:
    // - `bubble.ts`: the scroll of a long bubble, until the bubble goes.
    // - `seat-hint-view.ts`: the line of the seat, only while she is held.
    // - `stage-scene.ts`: the frame loop, and one frame between two steps of a load.
    expect(uses(/requestAnimationFrame\(/g)).toEqual({
      'bubble.ts': 2,
      'seat-hint-view.ts': 2,
      'stage-scene.ts': 2,
    })
  })

  it('have no other clock that redraws the page', () => {
    expect(uses(/setInterval\(|registerTicker|TickerPlugin|Ticker\.(?:shared|system)|autoUpdate: true/g)).toEqual({})
    // The one animation of script is paused as it is made (see `seat-motion.test.ts`).
    expect(uses(/\.animate\(/g)).toEqual({ 'seat-motion.ts': 1 })
  })
})

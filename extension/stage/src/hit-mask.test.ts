import { describe, expect, it } from 'vitest'

import { clearMask, createMask, fillMesh, fillTriangle, maskBounds, maskContains, maskToRects } from './hit-mask'

/** The cells of a mask as text, one line for each row. */
function draw(mask: ReturnType<typeof createMask>): string {
  const lines: string[] = []
  for (let row = 0; row < mask.rows; row++)
    lines.push(Array.from({ length: mask.cols }, (_, col) => (mask.data[row * mask.cols + col] ? '#' : '.')).join(''))
  return lines.join('\n')
}

function coveredArea(rects: Array<{ width: number, height: number }>): number {
  return rects.reduce((sum, rect) => sum + rect.width * rect.height, 0)
}

describe('createMask', () => {
  it('has enough cells to cover a size that is not a multiple of the cell', () => {
    const mask = createMask(25, 13, 10)

    expect(mask.cols).toBe(3)
    expect(mask.rows).toBe(2)
  })
})

describe('fillTriangle', () => {
  it('fills the cells of a square made of two triangles', () => {
    const mask = createMask(60, 60, 10)
    fillTriangle(mask, 10, 10, 40, 10, 10, 40)
    fillTriangle(mask, 40, 10, 40, 40, 10, 40)

    expect(draw(mask)).toBe([
      '......',
      '.###..',
      '.###..',
      '.###..',
      '......',
      '......',
    ].join('\n'))
  })

  it('touches every cell that a thin diagonal triangle crosses', () => {
    const mask = createMask(60, 60, 10)
    fillTriangle(mask, 0, 0, 60, 55, 58, 60)

    expect(maskContains(mask, 5, 3)).toBe(true)
    expect(maskContains(mask, 30, 27)).toBe(true)
    expect(maskContains(mask, 55, 57)).toBe(true)
    expect(maskContains(mask, 55, 5)).toBe(false)
    expect(maskContains(mask, 5, 55)).toBe(false)
  })

  it('does not mark a cell that the triangle leaves empty', () => {
    const mask = createMask(40, 40, 10)
    fillTriangle(mask, 0, 0, 10, 0, 0, 10)

    expect(draw(mask)).toBe(['#...', '....', '....', '....'].join('\n'))
  })

  it('cuts a triangle that reaches outside the window', () => {
    const mask = createMask(30, 30, 10)
    fillTriangle(mask, -100, -100, 200, -100, -100, 200)

    expect(draw(mask)).toBe(['###', '###', '###'].join('\n'))
  })

  it('does not mark the first column when the whole triangle is left of the window', () => {
    const mask = createMask(30, 30, 6)
    fillTriangle(mask, -10, 1, -2, 9, -4, 23)
    expect(maskBounds(mask)).toBeUndefined()
  })

  it('fills the full horizontal run of a triangle inside one row', () => {
    const mask = createMask(30, 24, 6)
    fillTriangle(mask, 14, 9, 20, 7, 7, 11)
    expect(draw(mask)).toBe(['.....', '.###.', '.....', '.....'].join('\n'))
  })

  it('skips a triangle that is flat, has no area, or has a value that is not a number', () => {
    const mask = createMask(30, 30, 10)
    fillTriangle(mask, 5, 5, 25, 5, 15, 5)
    fillTriangle(mask, 5, 5, 5, 5, 5, 5)
    fillTriangle(mask, Number.NaN, 5, 25, 5, 15, 25)

    expect(maskBounds(mask)).toBeUndefined()
  })
})

describe('fillMesh', () => {
  it('reads the triangles from the indices', () => {
    const mask = createMask(60, 60, 10)
    const positions = [10, 10, 40, 10, 10, 40, 40, 40]
    fillMesh(mask, positions, [0, 1, 2, 1, 3, 2], 6)

    expect(maskContains(mask, 15, 15)).toBe(true)
    expect(maskContains(mask, 35, 35)).toBe(true)
    expect(maskContains(mask, 55, 55)).toBe(false)
  })

  // Vertex 7 does not exist. A mistake that cuts it to the last vertex, or that wraps it around,
  // reads it as vertex 3, and then the triangle covers cells that the first one leaves empty.
  it('leaves out a triangle that names a vertex that does not exist', () => {
    const positions = [10, 10, 40, 10, 10, 40, 40, 40]
    const onlyValid = createMask(60, 60, 10)
    fillMesh(onlyValid, positions, [0, 1, 2], 3)
    const mask = createMask(60, 60, 10)
    fillMesh(mask, positions, [0, 1, 2, 0, 1, 7], 6)

    expect(draw(mask)).toBe(draw(onlyValid))
    expect(maskContains(mask, 35, 35)).toBe(false)
  })

  it('reads only as many indices as it is told', () => {
    const mask = createMask(60, 60, 10)
    const positions = [10, 10, 40, 10, 10, 40, 40, 40]
    fillMesh(mask, positions, [0, 1, 2, 1, 3, 2], 3)

    expect(maskContains(mask, 15, 15)).toBe(true)
    expect(maskContains(mask, 35, 35)).toBe(false)
  })
})

describe('maskContains and maskBounds', () => {
  it('tests a point in window coordinates', () => {
    const mask = createMask(60, 60, 10)
    fillTriangle(mask, 10, 10, 40, 10, 10, 40)

    expect(maskContains(mask, 12, 12)).toBe(true)
    expect(maskContains(mask, 50, 50)).toBe(false)
    expect(maskContains(mask, -1, 12)).toBe(false)
    expect(maskContains(mask, 12, 99)).toBe(false)
  })

  it('gives the box around the covered cells, cut at the size of the window', () => {
    const mask = createMask(55, 55, 10)
    fillTriangle(mask, 12, 12, 54, 12, 54, 54)

    expect(maskBounds(mask)).toEqual({ x: 10, y: 10, width: 45, height: 45 })
  })

  it('clears', () => {
    const mask = createMask(20, 20, 10)
    fillTriangle(mask, 0, 0, 20, 0, 0, 20)
    clearMask(mask)

    expect(maskBounds(mask)).toBeUndefined()
  })
})

describe('maskToRects', () => {
  it('joins equal runs of neighbor rows into one rectangle', () => {
    const mask = createMask(60, 60, 10)
    fillTriangle(mask, 10, 10, 40, 10, 10, 40)
    fillTriangle(mask, 40, 10, 40, 40, 10, 40)

    expect(maskToRects(mask, 64)).toEqual([{ x: 10, y: 10, width: 30, height: 30 }])
  })

  it('keeps a shape with different runs as several rectangles that cover exactly the cells', () => {
    const mask = createMask(60, 60, 10)
    // A head on a body: a narrow top and a wide bottom.
    mask.data.set([0, 1, 1, 0, 0, 0], 0 * 6)
    mask.data.set([0, 1, 1, 0, 0, 0], 1 * 6)
    mask.data.set([1, 1, 1, 1, 1, 0], 2 * 6)
    mask.data.set([1, 1, 1, 1, 1, 0], 3 * 6)

    const rects = maskToRects(mask, 64)

    expect(rects).toEqual([
      { x: 10, y: 0, width: 20, height: 20 },
      { x: 0, y: 20, width: 50, height: 20 },
    ])
    expect(coveredArea(rects)).toBe(20 * 20 + 50 * 20)
  })

  it('splits a run that the next row breaks', () => {
    const mask = createMask(40, 30, 10)
    mask.data.set([1, 1, 1, 1], 0)
    mask.data.set([1, 0, 0, 1], 4)

    expect(maskToRects(mask, 64)).toEqual([
      { x: 0, y: 0, width: 40, height: 10 },
      { x: 0, y: 10, width: 10, height: 10 },
      { x: 30, y: 10, width: 10, height: 10 },
    ])
  })

  it('has no rectangle for an empty mask', () => {
    expect(maskToRects(createMask(40, 40, 10), 64)).toEqual([])
  })

  it('cuts the last cells at the size of the window', () => {
    const mask = createMask(25, 25, 10)
    mask.data.fill(1)

    expect(maskToRects(mask, 64)).toEqual([{ x: 0, y: 0, width: 25, height: 25 }])
  })

  // A comb of one-cell teeth gives one rectangle for each tooth. The list has a limit, so the
  // cells are joined in blocks until the list fits, and the body is never made smaller.
  it('reduces a shape with too many rectangles to the limit and keeps every covered cell inside', () => {
    const mask = createMask(200, 100, 10)
    for (let row = 0; row < mask.rows; row += 1) {
      for (let col = 0; col < mask.cols; col += 1) {
        if ((row + col) % 2 === 0)
          mask.data[row * mask.cols + col] = 1
      }
    }
    expect(maskToRects(mask, 1000).length).toBeGreaterThan(64)

    const rects = maskToRects(mask, 64)

    expect(rects.length).toBeLessThanOrEqual(64)
    for (let row = 0; row < mask.rows; row++) {
      for (let col = 0; col < mask.cols; col++) {
        if (!mask.data[row * mask.cols + col])
          continue
        const x = col * 10 + 5
        const y = row * 10 + 5
        expect(rects.some(rect => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height)).toBe(true)
      }
    }
  })

  it('falls back to one rectangle when nothing else fits', () => {
    const mask = createMask(40, 40, 10)
    mask.data[0] = 1
    mask.data[15] = 1

    expect(maskToRects(mask, 1)).toEqual([{ x: 0, y: 0, width: 40, height: 40 }])
  })
})

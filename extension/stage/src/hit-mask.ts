import type { Rect } from './geometry'

/**
 * The hit mask: which parts of the window show her body and take the mouse.
 *
 * The stage fills a coarse grid with the triangles of the meshes that are drawn now, so the mask
 * follows the breath, the turn of the head, and the expression. The grid is cheap to fill. It does
 * not read pixels back from the graphics card. A mesh covers a little more than the pixels of its
 * texture, so the mask is always a bit larger than the drawn body and never smaller.
 *
 * The grid becomes a short list of rectangles for the main layer. That list has a limit, so a body
 * with many runs is reduced by joining cells in blocks of two until the list fits.
 */

export interface Mask {
  /** The side of one cell, in pixels. */
  cell: number
  cols: number
  rows: number
  /** The size of the area that the mask covers, in pixels. The cells at the edge may reach past it. */
  width: number
  height: number
  /** One byte for each cell, row by row. 1 means that the cell is covered. */
  data: Uint8Array
}

export function createMask(width: number, height: number, cell: number): Mask {
  const side = Math.max(1, cell)
  const cols = Math.max(1, Math.ceil(width / side))
  const rows = Math.max(1, Math.ceil(height / side))
  return { cell: side, cols, rows, width, height, data: new Uint8Array(cols * rows) }
}

export function clearMask(mask: Mask): void {
  mask.data.fill(0)
}

/** A triangle with less area than this, in square pixels, covers nothing that can be seen. */
const minTwiceArea = 0.25

/**
 * Marks every cell that the triangle touches.
 *
 * Each row of cells is a band. The part of the triangle in the band is convex, so the cells that it
 * touches are all the cells between its left and right ends.
 */
export function fillTriangle(
  mask: Mask,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
): void {
  if (!(Number.isFinite(ax) && Number.isFinite(ay) && Number.isFinite(bx) && Number.isFinite(by) && Number.isFinite(cx) && Number.isFinite(cy)))
    return
  if (Math.abs((bx - ax) * (cy - ay) - (cx - ax) * (by - ay)) < minTwiceArea)
    return

  // Order the vertices by height. The long edge and one of the two short edges
  // bound every horizontal slice of the triangle.
  if (ay > by) {
    ;[ax, bx] = [bx, ax]
    ;[ay, by] = [by, ay]
  }
  if (by > cy) {
    ;[bx, cx] = [cx, bx]
    ;[by, cy] = [cy, by]
  }
  if (ay > by) {
    ;[ax, bx] = [bx, ax]
    ;[ay, by] = [by, ay]
  }

  const { cell, cols, rows, data } = mask
  // A cell is half open: touching its far edge alone does not mark it.
  const topRow = Math.floor(ay / cell)
  const bottomRow = Math.ceil(cy / cell) - 1
  if (topRow === bottomRow) {
    // Whole triangles fit in one row surprisingly often at desktop scale. Their
    // projection across that row is a single run, with no edge clipping needed.
    if (topRow >= 0 && topRow < rows) {
      const left = Math.max(0, Math.floor(Math.min(ax, bx, cx) / cell))
      const right = Math.min(cols, Math.ceil(Math.max(ax, bx, cx) / cell))
      if (left < right)
        data.fill(1, topRow * cols + left, topRow * cols + right)
    }
    return
  }

  const longSlope = (cx - ax) / (cy - ay)
  const upperSlope = ay === by ? 0 : (bx - ax) / (by - ay)
  const lowerSlope = by === cy ? 0 : (cx - bx) / (cy - by)
  for (let row = Math.max(0, topRow); row <= Math.min(rows - 1, bottomRow); row++) {
    const top = Math.max(ay, row * cell)
    const bottom = Math.min(cy, (row + 1) * cell)
    const longTop = ax + (top - ay) * longSlope
    const longBottom = ax + (bottom - ay) * longSlope
    const shortTop = top < by ? ax + (top - ay) * upperSlope : bx + (top - by) * lowerSlope
    const shortBottom = bottom <= by ? ax + (bottom - ay) * upperSlope : bx + (bottom - by) * lowerSlope
    let left = Math.min(longTop, longBottom, shortTop, shortBottom)
    let right = Math.max(longTop, longBottom, shortTop, shortBottom)
    if (top <= by && bottom >= by) {
      left = Math.min(left, bx)
      right = Math.max(right, bx)
    }
    const firstCol = Math.max(0, Math.floor(left / cell))
    const lastCol = Math.min(cols - 1, Math.ceil(right / cell) - 1)
    if (lastCol >= firstCol)
      data.fill(1, row * cols + firstCol, row * cols + lastCol + 1)
  }
}

/**
 * Marks the triangles of one mesh.
 *
 * @param positions - The vertices as x, y pairs in the coordinates of the mask.
 * @param indices - The vertex numbers, three for each triangle.
 * @param indexCount - How many entries of `indices` to read.
 */
export function fillMesh(mask: Mask, positions: ArrayLike<number>, indices: ArrayLike<number>, indexCount: number): void {
  const vertexCount = Math.floor(positions.length / 2)
  const count = Math.min(indexCount, indices.length)
  for (let i = 0; i + 2 < count; i += 3) {
    const a = indices[i]!
    const b = indices[i + 1]!
    const c = indices[i + 2]!
    if (a >= vertexCount || b >= vertexCount || c >= vertexCount)
      continue
    fillTriangle(mask, positions[a * 2]!, positions[a * 2 + 1]!, positions[b * 2]!, positions[b * 2 + 1]!, positions[c * 2]!, positions[c * 2 + 1]!)
  }
}

export function maskContains(mask: Mask, x: number, y: number): boolean {
  if (!(x >= 0 && y >= 0 && x < mask.width && y < mask.height))
    return false
  const col = Math.floor(x / mask.cell)
  const row = Math.floor(y / mask.cell)
  return mask.data[row * mask.cols + col] === 1
}

/** The smallest rectangle around the covered cells, or `undefined` when nothing is covered. */
export function maskBounds(mask: Mask): Rect | undefined {
  let minCol = mask.cols
  let maxCol = -1
  let minRow = mask.rows
  let maxRow = -1
  for (let row = 0; row < mask.rows; row++) {
    for (let col = 0; col < mask.cols; col++) {
      if (mask.data[row * mask.cols + col] !== 1)
        continue
      minCol = Math.min(minCol, col)
      maxCol = Math.max(maxCol, col)
      minRow = Math.min(minRow, row)
      maxRow = Math.max(maxRow, row)
    }
  }
  if (maxCol < 0)
    return undefined
  return clipRect(mask, minCol, minRow, maxCol + 1, maxRow + 1)
}

function clipRect(mask: Mask, col0: number, row0: number, col1: number, row1: number): Rect {
  const x = col0 * mask.cell
  const y = row0 * mask.cell
  return {
    x,
    y,
    width: Math.min(col1 * mask.cell, mask.width) - x,
    height: Math.min(row1 * mask.cell, mask.height) - y,
  }
}

/** Joins the cells in blocks of two by two. A block is covered when any of its cells is. */
function coarsen(mask: Mask): Mask {
  const next = createMask(mask.width, mask.height, mask.cell * 2)
  for (let row = 0; row < mask.rows; row++) {
    for (let col = 0; col < mask.cols; col++) {
      if (mask.data[row * mask.cols + col] === 1)
        next.data[(row >> 1) * next.cols + (col >> 1)] = 1
    }
  }
  return next
}

/** One rectangle for each run of covered cells, with equal runs of neighbor rows joined into one. */
function runsToRects(mask: Mask): Rect[] {
  const rects: Rect[] = []
  let open = new Map<number, { col0: number, col1: number, row0: number }>()

  for (let row = 0; row <= mask.rows; row++) {
    const next = new Map<number, { col0: number, col1: number, row0: number }>()
    if (row < mask.rows) {
      let col = 0
      while (col < mask.cols) {
        if (mask.data[row * mask.cols + col] !== 1) {
          col++
          continue
        }
        const col0 = col
        while (col < mask.cols && mask.data[row * mask.cols + col] === 1)
          col++
        const col1 = col - 1
        const key = col0 * 65_536 + col1
        const continued = open.get(key)
        if (continued) {
          next.set(key, continued)
          open.delete(key)
        }
        else {
          next.set(key, { col0, col1, row0: row })
        }
      }
    }
    // What is left in `open` ended in the row above.
    for (const run of open.values())
      rects.push(clipRect(mask, run.col0, run.row0, run.col1 + 1, row))
    open = next
  }
  return rects
}

/**
 * The covered cells as at most `maxRects` rectangles.
 *
 * The rectangles cover all covered cells. When the exact list is too long, the cells are joined in
 * blocks, which makes the rectangles larger and fewer. The last step is one rectangle around all.
 */
export function maskToRects(mask: Mask, maxRects: number): Rect[] {
  const limit = Math.max(1, Math.floor(maxRects))
  let current = mask
  for (;;) {
    const rects = runsToRects(current)
    if (rects.length <= limit)
      return rects
    if (current.cols <= 1 && current.rows <= 1)
      break
    current = coarsen(current)
  }
  const bounds = maskBounds(mask)
  return bounds ? [bounds] : []
}

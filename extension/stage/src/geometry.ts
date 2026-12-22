/** A rectangle in CSS pixels. In the stage, one CSS pixel is one screen point. `y` grows downward. */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

export function rectRight(rect: Rect): number {
  return rect.x + rect.width
}

export function rectBottom(rect: Rect): number {
  return rect.y + rect.height
}

export function intersectRects(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const right = Math.min(rectRight(a), rectRight(b))
  const bottom = Math.min(rectBottom(a), rectBottom(b))
  if (right <= x || bottom <= y)
    return undefined
  return { x, y, width: right - x, height: bottom - y }
}

export function rectsOverlap(a: Rect, b: Rect): boolean {
  return intersectRects(a, b) !== undefined
}

export function unionRects(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return {
    x,
    y,
    width: Math.max(rectRight(a), rectRight(b)) - x,
    height: Math.max(rectBottom(a), rectBottom(b)) - y,
  }
}

export function rectsEqual(a: readonly Rect[], b: readonly Rect[]): boolean {
  if (a.length !== b.length)
    return false
  return a.every((rect, index) => {
    const other = b[index]
    return other !== undefined
      && rect.x === other.x && rect.y === other.y
      && rect.width === other.width && rect.height === other.height
  })
}

export function clamp(value: number, low: number, high: number): number {
  return Math.max(low, Math.min(high, value))
}

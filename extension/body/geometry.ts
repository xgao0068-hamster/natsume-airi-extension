/** A rectangle in screen points. `x` and `y` are the top-left corner, and `y` grows downward. */
export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** One window from the window list. The list runs from the front window to the back window. */
export interface WindowRect extends Rect {
  id: number
  pid?: number
  /** `false` means the window blocks others but is not a place to stand. */
  stand?: boolean
  /** `false` means the window is see-through. It never counts as a full-screen cover. */
  opaque?: boolean
}

/**
 * Whether the hit mask has to be filled again. Filling it rasterizes every triangle of her, and while she
 * only breathes most of the fills give the mask that is there already. So the places of the points are held
 * against those of the last fill, and not of the last look: a slow drift adds up, and does fill it anew.
 * It does not touch Pixi or Live2D, so a test can run it.
 */

/**
 * A point that moved by no more than this, in window points, does not change what a press hits: a mesh
 * reaches further past its painted pixels than that.
 */
export const OUTLINE_SLACK = 1.5
/** The mask is filled this often even when nothing seems to move, so that no mistake stays. */
export const OUTLINE_REFRESH_MS = 5000

export function createOutlineGate(options: { slack?: number, refreshMs?: number } = {}) {
  const slack = options.slack ?? OUTLINE_SLACK
  const refreshMs = options.refreshMs ?? OUTLINE_REFRESH_MS
  let filled = new Float32Array(0)
  let length = -1
  let filledAt = Number.NEGATIVE_INFINITY

  return {
    /**
     * Whether to fill the mask with these values: the places of the points, and whatever tells which meshes
     * they are, in steps larger than the slack. When it says yes, they are what is held against from now on.
     */
    due(values: Float32Array, count: number, nowMs: number, force = false): boolean {
      let changed = force || count !== length || nowMs - filledAt >= refreshMs
      for (let i = 0; !changed && i < count; i += 1) {
        // Written so that a value that is not a number counts as a change.
        changed = !(Math.abs(values[i]! - filled[i]!) <= slack)
      }
      if (!changed)
        return false
      if (filled.length < count)
        filled = new Float32Array(values.length)
      filled.set(values.subarray(0, count))
      length = count
      filledAt = nowMs
      return true
    },
  }
}

export type OutlineGate = ReturnType<typeof createOutlineGate>

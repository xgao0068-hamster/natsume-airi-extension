/**
 * Whether the Cubism Core has to work out the meshes again. While she only breathes, the parameters change by
 * little from frame to frame, and every second update gives the same picture to the eye. The values are held
 * against those of the last update that ran, not of the last frame, so a slow change does not stay away. What
 * jumps, as a blink, is never left out. It does not touch Pixi or the Cubism Core, so a test can run it.
 */

/** What the gate reads of the core model. The arrays are the same from frame to frame, and change in place. */
export interface GateModel {
  parameters: { ids: readonly string[], values: Float32Array, minimumValues: Float32Array, maximumValues: Float32Array }
  parts: { ids: readonly string[], opacities: Float32Array }
}

/**
 * A parameter that moved by more than this share of its range since the last update is not left out. Her breath
 * alone moves by about 5 % in a frame at 20 frames a second, and her idle motion lets her eyes wander all the
 * time, so neither of those may count.
 */
export const JUMP_SHARE = 0.08
/** The openings of the eyes and of the mouth: a lid is small on the screen and quick. A blink is far above this. */
export const LID_JUMP = 0.02
const LID = /^Param(?:Eye[LR]Open|MouthOpenY)$/
/** A part that changed by more than this is not left out. */
const PART_JUMP = 0.02

export function createUpdateGate(model: GateModel) {
  const { ids, values, minimumValues, maximumValues } = model.parameters
  const { opacities } = model.parts
  const most = Float32Array.from(ids, (id, i) => LID.test(id) ? LID_JUMP : Math.max(0.001, (maximumValues[i]! - minimumValues[i]!) * JUMP_SHARE))
  const held = new Float32Array(values.length)
  const heldParts = new Float32Array(opacities.length)
  let filled = false
  let left = false

  /** Whether anything jumped. Each one that did is named to `blame`, for the account of `stage-stats`. */
  function jumped(blame?: (name: string) => void): boolean {
    let any = false
    for (let i = 0; i < held.length; i += 1) {
      // Written so that a value that is not a number counts as a jump.
      if (!(Math.abs(values[i]! - held[i]!) <= most[i]!)) {
        any = true
        blame?.(ids[i]!)
      }
    }
    for (let i = 0; i < heldParts.length; i += 1) {
      if (!(Math.abs(opacities[i]! - heldParts[i]!) <= PART_JUMP)) {
        any = true
        blame?.(model.parts.ids[i]!)
      }
    }
    return any
  }

  return {
    /**
     * Whether to update now. Unless `quiet`, it always says yes. In a quiet time it leaves out every second
     * update, when nothing jumped.
     */
    due(quiet: boolean, blame?: (name: string) => void): boolean {
      if (quiet && filled && !left && !jumped(blame)) {
        left = true
        return false
      }
      left = false
      filled = true
      held.set(values)
      heldParts.set(opacities)
      return true
    },
  }
}

export type UpdateGate = ReturnType<typeof createUpdateGate>

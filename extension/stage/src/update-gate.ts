/**
 * Whether the Cubism Core has to work out the meshes again. While she only breathes, the parameters change by
 * little from frame to frame, and every second update gives the same picture to the eye. The values are held
 * against those of the last update that ran, not of the last frame, so a slow change does not stay away. What
 * jumps, as a blink, is never left out. It does not touch Pixi or the Cubism Core, so a test can run it.
 */

/** What the gate reads of the core model. The arrays are the same from frame to frame, and change in place. */
export interface GateModel {
  parameters: { ids: readonly string[], values: Float32Array, minimumValues: Float32Array, maximumValues: Float32Array }
  parts: { opacities: Float32Array }
}

/** A parameter that moved by more than this share of its range since the last update is not left out. */
export const JUMP_SHARE = 0.04
/** The eyes and the mouth: a lid is small on the screen and quick, so any change of it is drawn. */
const EXACT = /^Param(?:Eye|Mouth)/
/** Below this a value did not change. */
const SAME = 0.001

export function createUpdateGate(model: GateModel) {
  const { ids, values, minimumValues, maximumValues } = model.parameters
  const { opacities } = model.parts
  const most = Float32Array.from(ids, (id, i) => EXACT.test(id) ? SAME : Math.max(SAME, (maximumValues[i]! - minimumValues[i]!) * JUMP_SHARE))
  const held = new Float32Array(values.length)
  const heldParts = new Float32Array(opacities.length)
  let filled = false
  let left = false

  function jumped(): boolean {
    for (let i = 0; i < held.length; i += 1) {
      if (!(Math.abs(values[i]! - held[i]!) <= most[i]!))
        return true
    }
    for (let i = 0; i < heldParts.length; i += 1) {
      if (!(Math.abs(opacities[i]! - heldParts[i]!) <= SAME))
        return true
    }
    return false
  }

  return {
    /**
     * Whether to update now. Unless `quiet`, it always says yes. In a quiet time it leaves out every second
     * update, when nothing jumped.
     */
    due(quiet: boolean): boolean {
      if (quiet && filled && !left && !jumped()) {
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

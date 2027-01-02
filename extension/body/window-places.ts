/**
 * For the specs of the body: the character with the world, the calls, and the frames as places of the top left
 * corner of the stage window, which their numbers are written in. The character itself takes and gives her feet.
 */
import type { CharacterDeps, WorldInfo as FeetWorld } from './character'

import { FOOT_GAP } from '../shared/stage-frame'
import { createCharacter as createByFeet } from './character'

export type WorldInfo = Omit<FeetWorld, 'feetX' | 'feetY'> & { windowX: number, windowY: number }

export function createCharacter(deps: CharacterDeps) {
  let width = 0
  let height = 0
  let seatY = 0
  const feetX = (x: number) => x + width / 2
  const feetY = (y: number) => y + height - FOOT_GAP
  const x = (value: number | undefined) => value === undefined ? undefined : feetX(value)
  const y = (value: number | undefined) => value === undefined ? undefined : feetY(value)
  const character = createByFeet({
    ...deps,
    // A frame of a sitting body has the seat line in the place of the sole.
    emit: frame => deps.emit({ ...frame, x: frame.x - width / 2, y: frame.y - (frame.sitting ? seatY : height - FOOT_GAP) }),
  })
  return {
    ...character,
    setWorld({ windowX, windowY, ...world }: WorldInfo) {
      width = world.windowWidth
      height = world.windowHeight
      seatY = world.sit?.seatY ?? 0
      character.setWorld({ ...world, feetX: feetX(windowX), feetY: feetY(windowY) })
    },
    grab: (px?: number, py?: number, wx?: number, wy?: number) => character.grab(px, py, x(wx), y(wy)),
    drag: (px: number, py: number, wx: number, wy: number) => character.drag(px, py, feetX(wx), feetY(wy)),
    release: (vx: number, vy: number, wx?: number, wy?: number, px?: number, py?: number) => character.release(vx, vy, x(wx), y(wy), px, py),
    home: (wx?: number, wy?: number) => character.home(x(wx), y(wy)),
  }
}

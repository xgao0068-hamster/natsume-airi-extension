import type { Point, TimerHandle } from './ports'
import { dirname, join } from 'node:path'
import { dockFeet, homeFeet, windowAt, workAreaFor, workAreaForFeet } from './geometry'
import { encodePlacement, loadOldPlacement, loadPlacement } from './placement-store'
import { errorName, logLine } from './ports'
import { maxScaleFor } from './screen-fit'

import { MainLayerState } from './main-layer-state'

/** The place is written this long after the last change, in milliseconds. */
const PLACEMENT_SAVE_DELAY_MS = 1000

/** The size and the place on the Dock that are kept between two runs. */
export abstract class MainLayerPlacement extends MainLayerState {
  private placementDirty = false
  private writtenPlacement: string | undefined
  private placementTimer: TimerHandle | undefined

  /** Her place on the Dock edge of her display, straight below the given one. */
  protected dockBelow(feet: Point): Point {
    const area = workAreaFor(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), windowAt(feet, this.scale))
    return dockFeet(area, this.scale, feet.x)
  }

  protected startFeet(): Point {
    const primary = this.deps.display.getWorkArea()
    const saved = this.savedFeet
    if (!saved)
      return homeFeet(primary, this.scale)
    return dockFeet(workAreaForFeet(this.deps.display.getWorkAreas(), primary, saved.x, saved.y), this.scale, saved.x)
  }

  protected async loadPlacement(): Promise<void> {
    const store = this.deps.placement
    if (!store)
      return
    const kept = await loadPlacement(store.path, this.deps.readText)
    const old = kept ? undefined : await loadOldPlacement(join(dirname(store.path), 'placement.json'), this.deps.readText)
    const saved = kept ?? old
    if (!saved)
      return
    const { scale, footX, footY } = saved
    this.wantedScale = scale
    const primary = this.deps.display.getWorkArea()
    const area = footX === undefined ? primary : workAreaForFeet(this.deps.display.getWorkAreas(), primary, footX, footY)
    this.scale = Math.min(scale, maxScaleFor(area.height))
    this.savedFeet = footX === undefined ? undefined : { x: footX, y: footY }
    // The place of an earlier version is written once as it is kept now.
    if (old)
      this.queuePlacementSave()
    else
      this.writtenPlacement = encodePlacement(saved)
  }

  protected queuePlacementSave(): void {
    if (!this.deps.placement || this.disposed)
      return
    this.placementDirty = true
    if (this.placementTimer !== undefined)
      this.deps.clock.clearTimeout(this.placementTimer)
    this.placementTimer = this.deps.clock.setTimeout(() => {
      this.placementTimer = undefined
      this.flushPlacement()
    }, PLACEMENT_SAVE_DELAY_MS)
  }

  protected flushPlacement(): void {
    const store = this.deps.placement
    if (!store)
      return
    if (this.placementTimer !== undefined) {
      this.deps.clock.clearTimeout(this.placementTimer)
      this.placementTimer = undefined
    }
    // Without a change of its own, the layer leaves the file alone. A layer that did not get the body never has one.
    if (!this.placementDirty)
      return
    this.placementDirty = false
    const text = encodePlacement({ scale: this.wantedScale, footX: this.savedFeet?.x, footY: this.savedFeet?.y })
    if (text === this.writtenPlacement)
      return
    this.writtenPlacement = text
    store.writeText(store.path, text).catch((error: unknown) => {
      this.writtenPlacement = undefined
      this.placementDirty = true
      this.deps.logger.warn(logLine('placement-save-failed', { error: errorName(error) }))
    })
  }
}

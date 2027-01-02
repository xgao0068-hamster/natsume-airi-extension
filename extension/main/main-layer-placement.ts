import type { Rect, TimerHandle } from './ports'
import { frameIn } from '../shared/stage-frame'
import { dockBounds, homeBounds, workAreaFor, workAreaForDock } from './geometry'
import { encodePlacement, loadPlacement } from './placement-store'
import { errorName, logLine } from './ports'
import { frameShift, maxScaleFor } from './screen-fit'

import { MainLayerState } from './main-layer-state'

/** The place is written this long after the last change, in milliseconds. */
const PLACEMENT_SAVE_DELAY_MS = 1000

/** The size and the place on the Dock that are kept between two runs. */
export abstract class MainLayerPlacement extends MainLayerState {
  private placementDirty = false
  private writtenPlacement: string | undefined
  private placementTimer: TimerHandle | undefined

  /** The window on the Dock edge of its display, straight below the given place. */
  protected dockBelow(bounds: Rect): Rect {
    const area = workAreaFor(this.deps.display.getWorkAreas(), this.deps.display.getWorkArea(), bounds)
    return dockBounds(area, this.scale, bounds.x + frameIn(bounds).x)
  }

  protected startBounds(): Rect {
    const primary = this.deps.display.getWorkArea()
    if (this.savedDockX === undefined)
      return homeBounds(primary, this.scale)
    const area = workAreaForDock(this.deps.display.getWorkAreas(), primary, this.scale, this.savedDockX, this.savedDockY)
    return dockBounds(area, this.scale, this.savedDockX)
  }

  protected async loadPlacement(): Promise<void> {
    const store = this.deps.placement
    if (!store)
      return
    const saved = await loadPlacement(store.path, this.deps.readText)
    if (!saved)
      return
    this.wantedScale = saved.scale
    const primary = this.deps.display.getWorkArea()
    const area = saved.dockX === undefined
      ? primary
      : workAreaForDock(this.deps.display.getWorkAreas(), primary, saved.scale, saved.dockX, saved.dockY)
    this.scale = Math.min(saved.scale, maxScaleFor(area.height))
    // The file has the left side of the frame at its own size. Here it is the one at the size that is shown.
    this.savedDockX = saved.dockX === undefined ? undefined : saved.dockX + frameShift(saved.scale, this.scale)
    this.savedDockY = saved.dockY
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
    const dockX = this.savedDockX === undefined ? undefined : this.savedDockX + frameShift(this.scale, this.wantedScale)
    const text = encodePlacement({ scale: this.wantedScale, dockX, dockY: this.savedDockY })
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

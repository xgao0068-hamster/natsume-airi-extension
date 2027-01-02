import type { TimerHandle } from './ports'
import type { StageWindowPort } from './stage-window'
import { dirname, join } from 'node:path'
import { resizeAroundFeet } from './geometry'
import { guardClock } from './guard'
import { errorName, logLine } from './ports'
import { frameShift, placedBounds, placeWindow } from './screen-fit'
import { screenAt, ScreenSizes } from './screen-size'
import { ScrollSize } from './scroll-size'

import { MainLayerPlacement } from './main-layer-placement'

/** She is on another display for this long, and at rest, before she takes its size. */
const ARRIVE_DELAY_MS = 200

/** Her size: a change of it, the scrolls on her, and the size that each display has. */
export abstract class MainLayerSize extends MainLayerPlacement {
  private readonly screenSizes = new ScreenSizes()
  private arriveTimer: TimerHandle | undefined
  private scrollSizeMade: ScrollSize | undefined
  private resizedAt = Number.NEGATIVE_INFINITY

  /** Steps of the size that follow each other closely, as from the wheel or a slider, are one change. */
  protected countResize(): void {
    const now = this.deps.clock.now()
    if (now - this.resizedAt >= 5000)
      this.usage?.count('resize')
    this.resizedAt = now
  }

  private get scrollSize(): ScrollSize {
    return this.scrollSizeMade ??= new ScrollSize({
      clock: guardClock(this.deps.clock, this.guard, 'scroll-size'),
      scale: () => this.scale,
      max: () => {
        const window = this.window
        return window && !window.isDestroyed() ? this.maxScaleAt(placedBounds(window)) : Number.POSITIVE_INFINITY
      },
      apply: (scale) => {
        const window = this.window
        if (!window || window.isDestroyed() || !this.canInteract())
          return false
        this.resizeTo(window, scale)
        return true
      },
      begin: () => {
        this.roaming?.halt()
        // Smaller, she may leave the pointer. The scrolls still belong to her until they end.
        this.gate?.setDragging(true)
      },
      end: (changed) => {
        if (!this.drag.active)
          this.gate?.setDragging(false)
        if (!changed)
          return
        this.countResize()
        this.settings?.localChanged()
        this.director.trigger('resized')
      },
    })
  }

  /** A scroll on her with ⌥ held. */
  protected scrollOnHer(windowId: number, delta: number, precise: boolean): void {
    if (this.mouseBlockedByGame || this.window?.nativeId?.() !== windowId || !this.canInteract())
      return
    // She may just have come to this display: its size is the one to change.
    this.arriveNow()
    this.scrollSize.scroll(delta, precise)
  }

  /**
   * A size that was chosen. It is the size of the display that she is on, and it is kept. One that the display has
   * no room for gives the largest that fits, and does not lower a still larger size that was kept from before.
   */
  protected resizeTo(window: StageWindowPort, chosen: number): void {
    const max = this.maxScaleAt(placedBounds(window))
    this.wantedScale = chosen >= max ? Math.max(max, this.wantedScale) : chosen
    const screen = this.screenOf(window)
    if (screen !== undefined)
      this.screenSizes.record(screen, this.wantedScale)
    this.applySize(window, Math.min(this.wantedScale, max))
  }

  /** The kept size, no larger than her display has room for. */
  private fittedScale(window: StageWindowPort): number {
    return Math.min(this.wantedScale, this.maxScaleAt(placedBounds(window)))
  }

  /** Gives the window a new size around her feet. */
  private applySize(window: StageWindowPort, scale: number): void {
    // Keep the last Dock center even if she is now sitting on a window.
    // The left edge must describe the frame at the new scale.
    if (this.savedDockX !== undefined)
      this.savedDockX += frameShift(this.scale, scale)
    this.scale = scale
    placeWindow(window, resizeAroundFeet(placedBounds(window), scale))
    // A drag that runs reads the new size.
    this.dragFrame = undefined
    // The stage fits the body again in the new size and reports it. The body process hears of the new size then.
    this.queuePlacementSave()
  }

  /** The size was chosen in the menu, in Raycast, or in the settings: scrolls that wait are of no use. */
  protected dropScrolls(): void {
    this.scrollSizeMade?.cancel()
  }

  /** The window may be on another display now, or her display may have more or less room. */
  protected followScreen(): void {
    const window = this.window
    if (this.disposed || this.arriveTimer !== undefined || !window || window.isDestroyed())
      return
    const screen = this.screenOf(window)
    if ((screen === undefined || screen === this.screenSizes.screen) && this.fittedScale(window) === this.scale)
      return
    this.arriveTimer = guardClock(this.deps.clock, this.guard, 'screen-size').setTimeout(() => {
      this.arriveTimer = undefined
      this.arriveNow()
    }, ARRIVE_DELAY_MS)
  }

  /**
   * Takes the size of the display that she is on, as far as it fits there, once she rests there: not held, in the
   * air, or on her way.
   */
  private arriveNow(): void {
    const window = this.window
    if (this.disposed || !window || window.isDestroyed())
      return
    const screen = this.screenOf(window)
    const arrived = screen !== undefined && screen !== this.screenSizes.screen
    if (!arrived && this.fittedScale(window) === this.scale)
      return
    if (this.drag.active || this.motion === 'held' || this.motion === 'air' || this.walking || this.roaming?.travelling) {
      this.followScreen()
      return
    }
    if (arrived)
      this.wantedScale = this.screenSizes.arrive(screen, this.wantedScale) ?? this.wantedScale
    const scale = this.fittedScale(window)
    if (scale !== this.scale) {
      this.applySize(window, scale)
      this.settings?.localChanged()
    }
    this.queuePlacementSave()
  }

  private screenOf(window: StageWindowPort): string | undefined {
    const screens = this.deps.display.getScreens?.()
    return screens && screenAt(screens, placedBounds(window))
  }

  private get screenSizesPath(): string | undefined {
    const store = this.deps.placement
    return store && join(dirname(store.path), 'screen-sizes.json')
  }

  protected override async loadPlacement(): Promise<void> {
    await super.loadPlacement()
    const path = this.screenSizesPath
    if (path !== undefined)
      await this.screenSizes.load(() => this.deps.readText(path))
  }

  protected override flushPlacement(): void {
    super.flushPlacement()
    const store = this.deps.placement
    const path = this.screenSizesPath
    const text = path === undefined ? undefined : this.screenSizes.take()
    if (!store || path === undefined || text === undefined)
      return
    store.writeText(path, text).catch((error: unknown) => {
      this.screenSizes.failed()
      this.deps.logger.warn(logLine('placement-save-failed', { error: errorName(error) }))
    })
  }

  protected disposeSize(): void {
    this.scrollSizeMade?.stop()
    this.clearTimer(this.arriveTimer)
    this.arriveTimer = undefined
  }
}

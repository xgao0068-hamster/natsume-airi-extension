import type { StageOutbound } from '../../shared/messages'

/** What the drag message takes from a pointer event. */
export interface PointerPlace {
  screenX: number
  screenY: number
  /** The time of the event in milliseconds, in the clock of the page. */
  timeStamp: number
}

/**
 * The message for one pointer event of a drag. It carries the time of the event, so the main layer can tell
 * the speed of the pointer also when messages wait and arrive together. A time that the message cannot hold is
 * left out, so the drag goes on.
 */
export function dragMessage(phase: 'start' | 'move' | 'end', event: PointerPlace): StageOutbound {
  const time = event.timeStamp
  return {
    v: 1,
    type: 'drag',
    phase,
    x: event.screenX,
    y: event.screenY,
    ...(Number.isFinite(time) && time >= 0 ? { t: time } : {}),
  }
}

const HOLD_MS = 120
const DRAG_DISTANCE = 4

/** A tap stays in place. Only a hold or a move starts the carried pose and collar glide. */
export class StagePointer {
  private press?: PointerPlace
  private hold?: ReturnType<typeof setTimeout>
  private dragging = false
  private previousTap?: {
    point: PointerPlace
    timer: ReturnType<typeof setTimeout>
  }

  private readonly taps = new Set<ReturnType<typeof setTimeout>>()
  private onTap?: () => void
  private secondTap = false

  constructor(private readonly send: (message: StageOutbound) => void) {}

  down(point: PointerPlace, onBody: boolean, onTap?: () => void, double?: boolean): void {
    this.resetPress()
    if (!onBody) {
      this.previousTap = undefined
      return
    }
    this.onTap = onTap
    // Native clickCount is already available on down. Stop the first single
    // even if the second release arrives after the interval.
    if (double && this.isNearPreviousTap(point)) {
      this.secondTap = true
      this.cancelPreviousTap()
    }
    this.press = point
    this.hold = setTimeout(() => this.startDrag(), HOLD_MS)
  }

  move(point: PointerPlace): void {
    if (!this.press)
      return
    if (!this.dragging && this.distanceFrom(this.press, point) >= DRAG_DISTANCE)
      this.startDrag()
    if (this.dragging)
      this.send(dragMessage('move', point))
  }

  up(point: PointerPlace, double: boolean, doubleClickMs = 500): void {
    const press = this.press
    if (!press)
      return
    if (!this.dragging && (point.timeStamp - press.timeStamp >= HOLD_MS || this.distanceFrom(press, point) >= DRAG_DISTANCE))
      this.startDrag()
    if (this.dragging) {
      this.send(dragMessage('end', point))
    }
    else if (double && (this.secondTap || this.isNearPreviousTap(press))) {
      this.cancelPreviousTap()
      this.send({ v: 1, type: 'chat.open' })
    }
    else {
      const onTap = this.onTap
      const delay = Math.max(0, doubleClickMs - (point.timeStamp - press.timeStamp))
      const timer = setTimeout(() => {
        this.taps.delete(timer)
        if (this.previousTap?.timer === timer)
          this.previousTap = undefined
        onTap?.()
      }, delay)
      this.taps.add(timer)
      this.previousTap = { point: press, timer }
    }
    this.resetPress()
  }

  cancel(point?: PointerPlace): void {
    if (this.dragging && point)
      this.send(dragMessage('end', point))
    for (const timer of this.taps)
      clearTimeout(timer)
    this.taps.clear()
    this.previousTap = undefined
    this.resetPress()
  }

  cancelDrag(): void {
    if (this.dragging)
      this.cancel()
  }

  private isNearPreviousTap(point: PointerPlace): boolean {
    return this.previousTap !== undefined && this.distanceFrom(this.previousTap.point, point) < DRAG_DISTANCE * 2
  }

  private cancelPreviousTap(): void {
    if (!this.previousTap)
      return
    clearTimeout(this.previousTap.timer)
    this.taps.delete(this.previousTap.timer)
    this.previousTap = undefined
  }

  private distanceFrom(start: PointerPlace, end: PointerPlace): number {
    return Math.hypot(end.screenX - start.screenX, end.screenY - start.screenY)
  }

  private startDrag(): void {
    clearTimeout(this.hold)
    if (!this.press || this.dragging)
      return
    this.previousTap = undefined
    this.dragging = true
    this.send(dragMessage('start', this.press))
  }

  private resetPress(): void {
    clearTimeout(this.hold)
    this.press = undefined
    this.onTap = undefined
    this.secondTap = false
    this.dragging = false
  }
}

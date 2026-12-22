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
  private previousTap?: PointerPlace

  constructor(private readonly send: (message: StageOutbound) => void) {}

  down(point: PointerPlace, onBody: boolean): void {
    this.resetPress()
    if (!onBody) {
      this.previousTap = undefined
      return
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

  up(point: PointerPlace, double: boolean): void {
    const press = this.press
    if (!press)
      return
    if (!this.dragging && this.distanceFrom(press, point) >= DRAG_DISTANCE)
      this.startDrag()
    if (this.dragging) {
      this.send(dragMessage('end', point))
    }
    else if (double && this.previousTap && this.distanceFrom(this.previousTap, press) < DRAG_DISTANCE * 2) {
      this.previousTap = undefined
      this.send({ v: 1, type: 'chat.open' })
    }
    else {
      this.previousTap = press
    }
    this.resetPress()
  }

  cancel(point?: PointerPlace): void {
    if (this.dragging && point)
      this.send(dragMessage('end', point))
    this.previousTap = undefined
    this.resetPress()
  }

  cancelDrag(): void {
    if (this.dragging)
      this.cancel()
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
    this.dragging = false
  }
}

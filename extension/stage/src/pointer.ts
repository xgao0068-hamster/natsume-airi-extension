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

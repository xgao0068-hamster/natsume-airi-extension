/**
 * The numbers of the character in the body process. `character.ts` gives out the ones that others use.
 */
/** The scan rates that the character asks for, in Hz. The body process takes the larger of this and the rate that was configured. */
export const SCAN_IDLE_HZ = 5
/** While she stands on a window, a drag of that window is seen early. */
export const SCAN_ON_WINDOW_HZ = 20
/** While she is held or in the air, or a window moves. */
export const SCAN_ACTIVE_HZ = 60

/** A window smaller than this in a direction is not a window for her: it neither holds nor covers her. */
export const MIN_WINDOW_SIDE = 40
/** A change of a window frame below this many points is no change. */
export const MOVE_EPSILON = 0.5
/** A window that changed once and does not change in this many seconds was not dragged. */
export const DRAG_CONFIRM_SECONDS = 0.25
/** Let the Space notification arrive before interpreting a missing window as closed. */
export const MISSING_WINDOW_SECONDS = 0.6
/**
 * This long after her window is gone she is told to look down. It is a part of the wait before the fall, and it
 * gives a change of desktop the time to be reported.
 */
export const LEDGE_NOTICE_SECONDS = 0.15
/** A drag that does not change in this many seconds is over. */
export const DRAG_END_SECONDS = 0.2
export const DRAG_WATCH_SECONDS = 0.05
/** A missing window this soon after a Space switch is on the desktop that was left. */
export const SPACE_GONE_SECONDS = 2
/** The tick of the follower in the tracker. It is driven by the snapshots, not by a timer. */
export const FRAME_HOOK_SECONDS = 1 / 30
/** The rate of the loop is the one of the display, between these two, in Hz. */
export const MIN_RATE = 60
export const MAX_RATE = 240
/** A change of the speed of the window under her below this, in points per second, moves nothing. */
export const JOLT_MIN = 200
/** A change of the sideways speed of her window above this makes her take half a step back. */
export const STEP_BACK_SPEED = 1800
export const STEP_BACK_POINTS = 14
export const STEP_BACK_EVERY_SECONDS = 0.6
/** A window that does not move for this long has stopped. */
export const WINDOW_STILL_SECONDS = 0.08
/** Samples of a window that are farther apart than this are two moves. */
export const WINDOW_GAP_SECONDS = 0.1
/** How long ahead the landing is looked for, in steps. */
export const ETA_STEPS = 300
/** A floor that is higher than the last place by more than this is a step up to another display. */
export const EDGE_STEP = 24
/** A place of a trip is looked for this far to each side of where it was asked for, in points. */
export const SAME_PLACE = 150
/** She does not come down nearer to the pointer than this, in points from her figure. */
export const POINTER_ROOM = 200
/** Her window came to the front: after this long she says that she is in the way. */
export const IN_THE_WAY_SECONDS = 3
/** A trip is at most this many jumps. */
export const MAX_LEGS = 2
/** A window that she aims at may move this little and still be the same place. */
export const AIM_EPSILON = 4
/** She sits down where she is when the seat moves her no farther to a side than this. */
export const SIT_SHIFT = 40
/** She jumps down from the end of a window to this far past where she stands. */
export const DOWN_STEP = 80

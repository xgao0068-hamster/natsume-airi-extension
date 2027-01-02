/**
 * Size limits for every message between the layers.
 *
 * The limits are small on purpose. A message that passes the limits is cheap
 * to parse in the main process, which must not be blocked.
 */
export const LIMITS = Object.freeze({
  /** One line on the control socket, in bytes. */
  controlLineBytes: 16 * 1024,
  /**
   * Connections to the control socket at the same time. Hammerspoon has at most 8 commands on their way
   * (`C.MAX_OPEN` in control.lua), one connection that listens, and one that looks whether we are there.
   * A closed connection still counts until its close is seen here, so there is room to spare.
   */
  controlConnections: 32,
  /** One message between the main layer, the stage, and the body process, in bytes. */
  messageBytes: 64 * 1024,
  /** One frame from the official channel, in UTF-16 code units. A longer frame is dropped without a parse. */
  channelFrameBytes: 256 * 1024,
  /**
   * One frame from the official channel while a question of Raycast waits for its answer. An answer carries the
   * messages that went to the model, so in a long chat it is far longer than `channelFrameBytes`.
   */
  turnFrameChars: 2_000_000,
  /** The text of one bubble or one `say` command, in characters. */
  textChars: 2000,
  /** The name of an expression or a reaction, in characters. */
  nameChars: 64,
  /** The text of a fault report, in characters. */
  faultChars: 500,
  /** The rectangles in one hit region update. */
  hitRects: 64,
  /** The events in one body frame. */
  frameEvents: 8,
  /** The displays in one `body.world`. */
  displays: 16,
})

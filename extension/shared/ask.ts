/**
 * The `ask` command of the control socket, and the lines that answer it. The Raycast extension reads this file
 * too, so it imports nothing.
 *
 * One connection carries one question: `{"v":1,"type":"ask","protocol":1,"text":"..."}`. The extension answers
 * with lines `{"v":1,"ask":<kind>,...}` (`AskEvent`), and ends the connection after `done` or `failed`. A line
 * that is not taken gets `{"v":1,"ok":false,"reason":...}` instead. Closing the connection takes the question back.
 */

/**
 * The version of the command and of its lines. It goes up when one side could not read the other. The extension
 * answers another number with `{"ok":false,"reason":"version","protocol":<its own>}`.
 */
export const ASK_PROTOCOL = 1

/** Why a question failed. */
export const ASK_FAILURES = [
  'no-token',
  'bad-token',
  'unsupported-config',
  'auth-timeout',
  'not-ready',
  'no-model',
  'no-session',
  'airi-failed',
  'no-answer',
  'empty-answer',
  'connection-lost',
  'server-error',
  'frame-too-large',
  /** The extension stopped or started again while the question was here. */
  'restarted',
] as const
export type AskFailure = typeof ASK_FAILURES[number]

export type AskEvent
  /** The question is taken. `ahead` questions go before it. It is said again when that number changes. */
  = | { ask: 'queued', ahead: number }
    /** The official app cannot take the question yet. It was not sent, also after a `sent`. */
    | { ask: 'waiting-ready' }
    /** The question goes out now. This line is written before the send, so a sender that lost us counts it as out. */
    | { ask: 'sent' }
    /** The whole text of the answer so far. */
    | { ask: 'update', text: string }
    /** `confirmed`: the official app said that the turn is over. */
    | { ask: 'done', text: string, confirmed: boolean }
    /** `afterSend`: the question may be at the official app. It is not sent again. */
    | { ask: 'failed', code: AskFailure, afterSend: boolean }

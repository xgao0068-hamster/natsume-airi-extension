/**
 * The reasons why a question to Natsume fails.
 *
 * `afterSend` tells whether the question may have reached the official app. The question
 * is never sent again by itself, so the screen must say it when this is true.
 */
export type AskErrorCode
  = | 'empty'
    | 'too-long'
    | 'no-token'
    | 'bad-token'
    | 'unsupported-config'
    | 'not-running'
    | 'denied'
    | 'no-reply'
    | 'update-extension'
    | 'update-raycast'
    | 'restarted'
    | 'auth-timeout'
    | 'not-ready'
    | 'no-model'
    | 'no-session'
    | 'airi-failed'
    | 'busy'
    | 'no-answer'
    | 'empty-answer'
    | 'connection-lost'
    | 'server-error'
    | 'frame-too-large'
    | 'aborted'

export class AskError extends Error {
  readonly code: AskErrorCode
  readonly afterSend: boolean

  /** The message is a short English text for the developer. It never has the token or the question. */
  constructor(code: AskErrorCode, options: { afterSend?: boolean, message?: string } = {}) {
    super(options.message ?? code)
    this.name = 'AskError'
    this.code = code
    this.afterSend = options.afterSend ?? false
  }
}

export type ControlErrorCode = 'not-running' | 'denied' | 'no-reply' | 'rejected' | 'bad-input' | 'too-large' | 'bad-reply'

export class ControlError extends Error {
  readonly code: ControlErrorCode

  constructor(code: ControlErrorCode, message?: string) {
    super(message ?? code)
    this.name = 'ControlError'
    this.code = code
  }
}

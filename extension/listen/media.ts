/** The voice commands for what plays now. `media-control.js` looks and sends; here they are run one after another. */

export type MediaOutcome = 'done' | 'idle' | 'unknown' | 'failed'

/** `output`: what `media-control.js` printed, or `undefined` when it did not run to its end. */
export function parseMediaOutcome(output: string | undefined): MediaOutcome {
  const word = output?.trim()
  return word === 'done' || word === 'idle' || word === 'unknown' ? word : 'failed'
}

/** The second of two commands looks only after the first one was sent. */
export function createMediaControl(run: (command: string) => Promise<string | undefined>): (command: string) => Promise<MediaOutcome> {
  let last: Promise<unknown> = Promise.resolve()
  return (command) => {
    const next = last.then(() => run(command)).catch(() => undefined).then(parseMediaOutcome)
    last = next
    return next
  }
}

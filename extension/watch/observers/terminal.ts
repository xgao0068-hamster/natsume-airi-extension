/**
 * Whether you are at the terminal or the application of a line of a log: then you see it yourself and she
 * says nothing. The port of `front` of `watch/shell.lua`. No name of an application is logged.
 */
const TERMINALS: ReadonlySet<string> = new Set(['dev.warp.Warp-Stable', 'com.apple.Terminal', 'com.googlecode.iterm2', 'com.mitchellh.ghostty', 'net.kovidgoyal.kitty', 'io.alacritty'])
/** `TERM_PROGRAM` of a terminal, where the hook has no bundle identifier. */
const TERM_PROGRAM: Readonly<Record<string, string>> = Object.freeze({
  'WarpTerminal': 'dev.warp.Warp-Stable',
  'Apple_Terminal': 'com.apple.Terminal',
  'iTerm.app': 'com.googlecode.iterm2',
})

/** The bundle identifier that `app` of a log line means. */
export const bundleOf = (app: string): string => Object.hasOwn(TERM_PROGRAM, app) ? TERM_PROGRAM[app]! : app

/** `front`: the application in front. A line that names none: any terminal counts. */
export function inFront(front: string, app: string): boolean {
  const bundle = bundleOf(app)
  return bundle !== '' ? front === bundle : TERMINALS.has(front) || front.startsWith('com.jetbrains.')
}

/** A bundle identifier that may be given to `open -b`. The log can be written by any program. */
export const isBundle = (value: string): boolean => /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/.test(value)

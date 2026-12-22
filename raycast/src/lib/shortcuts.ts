/**
 * Lists and runs the shortcuts of the system with `/usr/bin/shortcuts`.
 *
 * The name of a shortcut is one argument of the process. It never goes through a shell.
 * No input goes to the shortcut: the process has no standard input, and the command has no
 * `--input-path`, so the clipboard and the selected text stay out.
 */

export const SHORTCUTS_BIN = '/usr/bin/shortcuts'
export const MAX_NAME_CHARS = 200

export interface ExecResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

export type Exec = (file: string, args: string[], options: { timeoutMs: number, maxBytes: number }) => Promise<ExecResult>

export type ShortcutsErrorCode = 'list-failed' | 'run-failed' | 'bad-name' | 'timeout'

export class ShortcutsError extends Error {
  readonly code: ShortcutsErrorCode
  constructor(code: ShortcutsErrorCode) {
    super(code)
    this.name = 'ShortcutsError'
    this.code = code
  }
}

/** The names that are safe to hand to the program as an argument. */
export function isRunnableName(name: string): boolean {
  return name.trim() !== ''
    && name.length <= MAX_NAME_CHARS
    // An option of the program would start with a dash.
    && !name.startsWith('-')
    // eslint-disable-next-line no-control-regex
    && !/[\u0000-\u001F\u007F]/.test(name)
}

export async function listShortcuts(launch: Exec): Promise<string[]> {
  const result = await launch(SHORTCUTS_BIN, ['list'], { timeoutMs: 10_000, maxBytes: 1_000_000 })
  if (result.timedOut || result.code !== 0)
    throw new ShortcutsError('list-failed')
  return result.stdout
    .split('\n')
    .map(line => line.replace(/\r$/, ''))
    .filter(line => line.trim() !== '')
}

export async function runShortcut(launch: Exec, name: string): Promise<void> {
  if (!isRunnableName(name))
    throw new ShortcutsError('bad-name')
  const result = await launch(SHORTCUTS_BIN, ['run', name], { timeoutMs: 5 * 60_000, maxBytes: 64_000 })
  if (result.timedOut)
    throw new ShortcutsError('timeout')
  if (result.code !== 0)
    throw new ShortcutsError('run-failed')
}

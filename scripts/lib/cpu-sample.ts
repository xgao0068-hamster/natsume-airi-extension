/**
 * Reads how much processor time the processes took between two looks of `ps`. The share is of one core, as
 * in Activity Monitor. It runs no command itself, so a test can run it.
 */

/** The arguments of `ps` for every process: its id, the time that it took so far, and its command. */
// `-ww`: the command is not cut off at the width of a terminal.
export const PS_ARGS = ['-Awwo', 'pid=,time=,command=']

export interface ProcessSample {
  pid: number
  /** The processor time so far. */
  cpuMs: number
  command: string
}

/** The `time` of `ps`: `[days-][hours:]minutes:seconds[.hundredths]`. */
export function parseCpuTime(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/.exec(text)
  if (!match)
    return undefined
  const [, days = '0', hours = '0', minutes, seconds] = match
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000
}

export function parsePs(output: string): ProcessSample[] {
  return output.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(line)
    const cpuMs = match && parseCpuTime(match[2]!)
    return match && typeof cpuMs === 'number' ? [{ pid: Number(match[1]), cpuMs, command: match[3]! }] : []
  })
}

export type ProcessKind = 'renderer' | 'gpu' | 'main' | 'other'

/** What a process of an Electron app does, by the switches of its command. */
export function processKind(command: string): ProcessKind {
  if (command.includes('--type=renderer'))
    return 'renderer'
  if (command.includes('--type=gpu-process'))
    return 'gpu'
  return command.includes('--type=') ? 'other' : 'main'
}

/** The share of one core, in percent, of each process that was there at both looks. */
export function cpuShares(before: readonly ProcessSample[], after: readonly ProcessSample[], wallMs: number): Array<ProcessSample & { share: number }> {
  const start = new Map(before.map(sample => [sample.pid, sample.cpuMs]))
  return after.flatMap((sample) => {
    const from = start.get(sample.pid)
    return from === undefined || !(wallMs > 0) ? [] : [{ ...sample, share: (sample.cpuMs - from) / wallMs * 100 }]
  })
}

/**
 * The account of `measure:cpu` and `measure:stage` (PRO-1470): which process is what, the saved result, the
 * comparison with an older one, and the gates. It runs nothing, so a test can run it.
 */

import type { StageStats } from '../../extension/shared/messages'
import type { ActionReport } from './action-frames'
import type { ProcessSample } from './cpu-sample'

import { strideOf } from '../../extension/stage/src/frame-rate'
import { cpuShares, processKind } from './cpu-sample'

export const HER = 'AIRI 画她的渲染进程'
export const OTHER_RENDERERS = 'AIRI 其他渲染进程'
export const GPU = 'AIRI 显卡进程'
export const MAIN = 'AIRI 主进程'
const BACKGROUND = 'AIRI 后台进程'
const UNNAMED = `${BACKGROUND}（没报名字）`
const HELPERS = 'AIRI 其他辅助进程'

export const BREATHING = '站着只呼吸'
export const USUAL = '平常待着'

/** The fewest frames a second while she stands and only breathes, on most displays (see `fpsFloor`). */
export const MIN_FPS = 29
/** How far under the frames that a display allows she may be. */
const FPS_ROOM = 0.97
/**
 * Two rates that differ by no more than this share are one display: `measure:cpu` has the rate that the page
 * measured, and two runs do not read the same number.
 */
const SAME_HERTZ = 0.03
/** How much the time of a frame and the memory of the graphics process may grow since the older result. */
export const MOST_GROWTH = 1.15

/** `rss` is in KiB. `comm` is last, for its path has spaces. */
export const PS_TABLE_ARGS = ['-Awwo', 'pid=,rss=,comm=']

export interface TableEntry {
  rssMb: number
  /** The path of the program. */
  comm: string
}

export function parseTable(output: string): Map<number, TableEntry> {
  const table = new Map<number, TableEntry>()
  for (const line of output.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line)
    if (match)
      table.set(Number(match[1]), { rssMb: Number(match[2]) / 1024, comm: match[3]! })
  }
  return table
}

const UNIT_MB: Record<string, number> = { B: 1 / 1024 / 1024, KB: 1 / 1024, MB: 1, GB: 1024 }

/** The footprint of one process in MiB, from the output of `footprint <pid>`. */
export function parseFootprint(output: string): number | undefined {
  const match = /phys_footprint:\s*([\d.]+)\s*([KMG]?B)\b/.exec(output) ?? /Footprint:\s*([\d.]+)\s*([KMG]?B)\b/.exec(output)
  return match ? Number(match[1]) * UNIT_MB[match[2]!]! : undefined
}

/** `AC Power` or `Battery Power`, from `pmset -g batt`. */
export function parsePower(output: string): string | null {
  return /drawing from '([^']+)'/.exec(output)?.[1] ?? null
}

export interface Classify {
  /** `AIRI.app/Contents/` */
  app: string
  her: number | undefined
  /** The background processes of the extension, by id, as she reports them. */
  named: ReadonlyMap<number, string>
}

/** The name under which a process is counted, or `undefined` when it is not counted. */
export function classify(pid: number, comm: string, command: string, options: Classify): string | undefined {
  const own = /\/(natsume-[a-z-]+)$/.exec(comm)
  if (own)
    return own[1]
  const system = /^\/(?:System|usr)\/(?:.*\/)?(WindowServer|coreaudiod|replayd)$/.exec(comm)
  if (system)
    return system[1]
  if (!comm.includes(options.app))
    return undefined
  switch (processKind(command)) {
    case 'renderer': return pid === options.her ? HER : OTHER_RENDERERS
    case 'gpu': return GPU
    // Another program of the bundle has no `--type=` either, for example a helper that handles crashes.
    case 'main': return comm.includes(`${options.app}MacOS/`) ? MAIN : HELPERS
    default: {
      const name = options.named.get(pid)
      if (name)
        return `${BACKGROUND} ${name}`
      return command.includes('--utility-sub-type=node.mojom.NodeService') ? UNNAMED : HELPERS
    }
  }
}

export interface Row {
  name: string
  /** How many processes have this name. */
  count: number
  /** Percent of one core. */
  cpu: number
  memoryMb: number | null
  /** `footprint` or `rss`. Only two of the same kind are compared by the gates. */
  memoryFrom: 'footprint' | 'rss' | null
}

const round = (value: number, digits = 1): number => Number(value.toFixed(digits))

/** The counted processes, one row for each name, the busiest first. */
export function rowsOf(input: {
  before: readonly ProcessSample[]
  after: readonly ProcessSample[]
  wallMs: number
  table: ReadonlyMap<number, TableEntry>
  /** The footprint in MiB of the processes that were asked for one. */
  footprints: ReadonlyMap<number, number>
  nameOf: (pid: number, comm: string, command: string) => string | undefined
}): Row[] {
  const rows = new Map<string, Row>()
  for (const sample of cpuShares(input.before, input.after, input.wallMs)) {
    const entry = input.table.get(sample.pid)
    const name = entry && input.nameOf(sample.pid, entry.comm, sample.command)
    if (!name)
      continue
    const footprint = input.footprints.get(sample.pid)
    const memory = footprint ?? entry.rssMb
    const from = footprint === undefined ? 'rss' : 'footprint'
    const row = rows.get(name)
    if (!row) {
      rows.set(name, { name, count: 1, cpu: sample.share, memoryMb: memory, memoryFrom: from })
      continue
    }
    row.count += 1
    row.cpu += sample.share
    row.memoryMb = (row.memoryMb ?? 0) + memory
    if (from === 'rss')
      row.memoryFrom = 'rss'
  }
  return [...rows.values()]
    .map(row => ({ ...row, cpu: round(row.cpu), memoryMb: row.memoryMb === null ? null : round(row.memoryMb) }))
    .sort((a, b) => b.cpu - a.cpu)
}

/** Programs that are known to keep the graphics card busy. */
const HEAVY = ['OBS', 'Blender', 'Final Cut Pro', 'DaVinci Resolve', 'Adobe Premiere Pro', 'osu!']
/** A graphics process of another program that takes this share of a core is at work. */
const BUSY_GPU_SHARE = 5

/** What to close before a measure. It is printed only, and not saved: it names other programs. */
export function remindersOf(input: {
  shares: readonly (ProcessSample & { share: number })[]
  table: ReadonlyMap<number, TableEntry>
  app: string
}): string[] {
  const running = [...input.table.values()].map(entry => entry.comm.slice(entry.comm.lastIndexOf('/') + 1))
  const reminders: string[] = []
  if (running.includes('Hammerspoon'))
    reminders.push('Hammerspoon 还在跑，旧插件会占处理器和显卡。')
  const heavy = new Set(HEAVY.filter(name => running.includes(name)))
  for (const sample of input.shares) {
    const comm = input.table.get(sample.pid)?.comm
    if (!comm || comm.includes(input.app) || sample.share < BUSY_GPU_SHARE)
      continue
    if (!sample.command.includes('--type=gpu-process') && !comm.endsWith('com.apple.WebKit.GPU'))
      continue
    heavy.add(/\/([^/]+)\.app\//.exec(comm)?.[1] ?? comm.slice(comm.lastIndexOf('/') + 1))
  }
  if (heavy.size > 0)
    reminders.push(`这些程序也在用显卡：${[...heavy].join('、')}。`)
  return reminders
}

export interface Section {
  name: string
  tier: string | null
  fps: number | null
  /** The time of one frame of her stage. */
  frameMs: number | null
  processes: Row[]
}

/** The frames a second and the time of a frame, from the account of the stage. */
export function frameFacts(stats: StageStats | undefined): Pick<Section, 'tier' | 'fps' | 'frameMs'> {
  if (!stats || !(stats.seconds > 0))
    return { tier: null, fps: null, frameMs: null }
  const frames = stats.paces.reduce((total, pace) => total + pace.frames, 0)
  const frame = stats.parts.find(part => part.name === 'frame')
  return {
    tier: stats.tier,
    fps: round(frames / stats.seconds),
    frameMs: frame && frame.calls > 0 ? round(frame.ms / frame.calls, 3) : null,
  }
}

export interface Meta {
  /** The model of the hardware, as `sysctl -n hw.model` says it. Never the host name. */
  machine: string
  /** A name that you give with `--machine`, for two machines of one model. */
  label: string | null
  hertz: number | null
  power: string | null
  commit: string | null
  time: string
  seconds: number
  scale: number | null
  hidden?: boolean
}

export interface Result {
  version: 1
  tool: 'measure:cpu' | 'measure:stage'
  meta: Meta
  sections: Section[]
  /** Optional diagnostics, kept out of the baseline sections and their gates. */
  actions?: ActionReport
}

/** Reads a saved result. It throws on anything else, so that a wrong file never passes. */
export function parseResult(text: string): Result {
  const value = JSON.parse(text) as Partial<Result> | null
  const meta = value?.meta
  if (value?.version !== 1 || (value.tool !== 'measure:cpu' && value.tool !== 'measure:stage')
    || typeof meta?.machine !== 'string' || !Array.isArray(value.sections) || value.sections.length === 0
    || !value.sections.every(section => typeof section?.name === 'string' && Array.isArray(section.processes))) {
    throw new Error('这不是量占用存下的结果文件。')
  }
  return value as Result
}

/** Why two results cannot be compared, or `undefined` when they can. */
export function refusal(old: Result, now: Result): string | undefined {
  if (old.tool !== now.tool)
    return `一份是 ${old.tool} 的结果，一份是 ${now.tool} 的。`
  if (old.meta.machine !== now.meta.machine || old.meta.label !== now.meta.label) {
    const name = (meta: Meta): string => meta.label ? `${meta.machine}（${meta.label}）` : meta.machine
    return `机器不同：${name(old.meta)} 和 ${name(now.meta)}。`
  }
  if (old.meta.hertz === null || now.meta.hertz === null)
    return '有一份没有记到刷新率。'
  if (Math.abs(old.meta.hertz - now.meta.hertz) > SAME_HERTZ * Math.min(old.meta.hertz, now.meta.hertz))
    return `刷新率不同：${old.meta.hertz} Hz 和 ${now.meta.hertz} Hz。`
  return undefined
}

function change(label: string, old: number | null, now: number | null, unit: string): string {
  const shown = (value: number | null): string => value === null ? '没有数' : `${value}${unit}`
  let delta = ''
  if (old !== null && now !== null) {
    const difference = round(now - old, 3)
    const sign = difference > 0 ? '+' : ''
    const percent = old === 0 ? '' : `，${sign}${round(difference / old * 100)}%`
    delta = `（${sign}${difference}${unit}${percent}）`
  }
  return `  ${label}：${shown(old)} → ${shown(now)}${delta}`
}

export function totalOf(rows: readonly Row[]): { cpu: number, memoryMb: number } {
  return {
    cpu: round(rows.reduce((total, row) => total + row.cpu, 0)),
    memoryMb: round(rows.reduce((total, row) => total + (row.memoryMb ?? 0), 0)),
  }
}

/** How much each item changed. Call it only when `refusal` says nothing. */
export function compareLines(old: Result, now: Result): string[] {
  const lines = [`和上次比（上次：提交 ${old.meta.commit ?? '不明'}，${old.meta.time}）：`]
  if (!!old.meta.hidden !== !!now.meta.hidden)
    lines.push('  注意：窗口显示方式不同，数字不完全可比。')
  for (const key of ['power', 'seconds', 'scale'] as const) {
    if (old.meta[key] !== now.meta[key])
      lines.push(`  注意：${key} 不同（${old.meta[key]} 和 ${now.meta[key]}），数字不完全可比。`)
  }
  for (const section of now.sections) {
    const before = old.sections.find(other => other.name === section.name)
    if (!before) {
      lines.push(`【${section.name}】上次没量。`)
      continue
    }
    lines.push(`【${section.name}】`)
    if (before.tier !== section.tier)
      lines.push(`  注意：档位不同（${before.tier} 和 ${section.tier}）。`)
    lines.push(change('每秒帧数', before.fps, section.fps, ''))
    lines.push(change('每帧毫秒数', before.frameMs, section.frameMs, ' ms'))
    const names = new Set([...section.processes, ...before.processes].map(row => row.name))
    for (const name of names) {
      const a = before.processes.find(row => row.name === name)
      const b = section.processes.find(row => row.name === name)
      if (!a || !b) {
        lines.push(`  ${name}：${a ? '上次有，这次没有' : '这次新出现'}`)
        continue
      }
      lines.push(change(`${name} 处理器`, a.cpu, b.cpu, '%'), change(`${name} 内存`, a.memoryMb, b.memoryMb, ' MB'))
    }
    const a = totalOf(before.processes)
    const b = totalOf(section.processes)
    lines.push(change('合计处理器', a.cpu, b.cpu, '%'), change('合计内存', a.memoryMb, b.memoryMb, ' MB'))
  }
  if (now.actions) {
    if (!old.actions) {
      lines.push('【固定动作】上次没有固定动作记录。')
    }
    else {
      lines.push('【固定动作】仅供诊断。')
      for (const key of ['p95', 'p99', 'max'] as const) {
        const label = key === 'max' ? '最长' : key.toUpperCase()
        lines.push(change(`出帧间隔 ${label}`, old.actions.overall.intervalMs[key], now.actions.overall.intervalMs[key], ' ms'))
        lines.push(change(`绘制耗时 ${label}`, old.actions.overall.renderMs[key], now.actions.overall.renderMs[key], ' ms'))
      }
      lines.push(`  最长间隔对应动作：${old.actions.overall.longest.action} → ${now.actions.overall.longest.action}`)
    }
  }
  return lines
}

const gpuMemory = (section: Section | undefined): number | null => {
  const row = section?.processes.find(other => other.name === GPU)
  return row?.memoryFrom === 'footprint' ? row.memoryMb : null
}

/**
 * The gate of the frames. A display draws her breathing on every n-th refresh, so for some rates, 144 Hz for
 * one, even a full rate is under `MIN_FPS`.
 */
export function fpsFloor(hertz: number | null): number {
  return hertz === null ? MIN_FPS : Math.min(MIN_FPS, round(hertz / strideOf('rest', hertz) * FPS_ROOM, 2))
}

/** What failed, one line for each item. A number that is missing fails too. */
export function gateFailures(now: Result, old?: Result): string[] {
  const failures: string[] = []
  const breathing = now.sections.find(section => section.name === BREATHING)
  if (!breathing || breathing.fps === null)
    failures.push(`${BREATHING}：没量到帧数。`)
  else if (breathing.fps < fpsFloor(now.meta.hertz))
    failures.push(`${BREATHING}：每秒 ${breathing.fps} 帧，少于 ${fpsFloor(now.meta.hertz)} 帧（档位 ${breathing.tier}）。`)
  for (const before of old?.sections ?? []) {
    const section = now.sections.find(other => other.name === before.name)
    const items = [
      ['每帧毫秒数', before.frameMs, section?.frameMs ?? null, ' ms'],
      ['显卡进程内存', gpuMemory(before), gpuMemory(section), ' MB'],
    ] as const
    for (const [label, was, is, unit] of items) {
      if (was === null || is === null)
        failures.push(`${before.name}：${label}没法比（${was === null ? '上次' : '这次'}没量到）。`)
      else if (is > was * MOST_GROWTH + 1e-9)
        failures.push(`${before.name}：${label} ${is}${unit}，超过上次 ${was}${unit} 的 ${MOST_GROWTH} 倍。`)
    }
  }
  return failures
}

export function rowLines(rows: readonly Row[]): string[] {
  const memory = (row: Row): string => row.memoryMb === null ? '内存没量到' : `${row.memoryMb} MB（${row.memoryFrom}）`
  const total = totalOf(rows)
  const times = (row: Row): string => row.count > 1 ? ` ×${row.count}` : ''
  return [
    ...rows.map(row => `  ${row.name}${times(row)}：${row.cpu}%，${memory(row)}`),
    `  合计：${total.cpu}%，${total.memoryMb} MB`,
  ]
}

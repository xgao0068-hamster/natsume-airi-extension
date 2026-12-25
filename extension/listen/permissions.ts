/**
 * The three permissions of listening. Nothing here asks by itself: macOS asks only after you press a button
 * of the voice page. The messages have the form of the settings page (`{ type, name, what }`), and the rows
 * are what the page draws.
 */
import { execFile } from 'node:child_process'

export const PERMISSIONS = ['microphone', 'input', 'accessibility'] as const
export type PermissionName = typeof PERMISSIONS[number]
export type PermissionState = 'granted' | 'denied' | 'undetermined'
export type PermissionStates = Record<PermissionName, PermissionState>

interface Text {
  label: string
  why: string
  /** The pane of System Settings, and what to do there. */
  where: string
  pane: string
}

export const PERMISSION_TEXT: Readonly<Record<PermissionName, Text>> = Object.freeze({
  microphone: {
    label: '麦克风',
    why: '录你说的话。没给时，「听你说话」还由 Hammerspoon 做。',
    where: '系统设置 → 隐私与安全性 → 麦克风，打开 AIRI',
    pane: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  },
  input: {
    label: '输入监控',
    why: '知道右 ⌥ 按下和松开。没给时，「听你说话」还由 Hammerspoon 做。',
    where: '系统设置 → 隐私与安全性 → 输入监控，打开 AIRI，再重开 AIRI',
    pane: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent',
  },
  accessibility: {
    label: '辅助功能',
    why: '听写时认出输入框并打字；先看再做时 Esc、回车不传给前台应用。没给时听写改为点「复制」。',
    where: '系统设置 → 隐私与安全性 → 辅助功能，打开 AIRI',
    pane: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  },
})

/**
 * Whether the extension may take `listen`: without the microphone or Input Monitoring it cannot. Without
 * Accessibility a dictation is offered to copy.
 */
export function listenPermitted(states: PermissionStates | undefined): boolean {
  return states?.microphone === 'granted' && states.input === 'granted'
}

export type Run = (file: string, args: readonly string[]) => Promise<{ code: number, stdout: string }>

/** A request waits for your answer to the question of macOS. */
export const runPermissionProgram: Run = (file, args) => new Promise((resolve) => {
  execFile(file, [...args], { timeout: 120_000 }, (error, stdout) => {
    resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout: String(stdout) })
  })
})

export function parseStates(line: string): PermissionStates | undefined {
  let value: Partial<Record<PermissionName, unknown>> | null
  try {
    value = JSON.parse(line) as typeof value
  }
  catch {
    return undefined
  }
  const states = {} as PermissionStates
  for (const name of PERMISSIONS) {
    const state = value?.[name]
    if (state !== 'granted' && state !== 'denied' && state !== 'undetermined')
      return undefined
    states[name] = state
  }
  return states
}

export interface PermissionRow {
  name: PermissionName
  label: string
  why: string
  /** `undefined`: not looked at yet, or the helper did not say. */
  state?: PermissionState
  /** Where to turn it on. It is there while it is not given. */
  where?: string
}

export interface PermissionDeps {
  run: Run
  /** `natsume-permission`. */
  helper: string
  /** The page draws the rows again. */
  changed: () => void
}

export class ListenPermissions {
  private readonly deps: PermissionDeps
  private states: PermissionStates | undefined

  constructor(deps: PermissionDeps) {
    this.deps = deps
  }

  current(): PermissionStates | undefined {
    return this.states
  }

  /** Looks without asking. */
  async refresh(): Promise<void> {
    const { code, stdout } = await this.deps.run(this.deps.helper, ['status'])
    this.states = code === 0 ? parseStates(stdout) : undefined
    this.deps.changed()
  }

  /** A message of the settings page. `true`: it was one of these. */
  async onPage(message: unknown): Promise<boolean> {
    if (typeof message !== 'object' || message === null)
      return false
    const { type, name, what } = message as Record<string, unknown>
    if (type !== 'listenPermission' || !PERMISSIONS.includes(name as PermissionName))
      return false
    const permission = name as PermissionName
    if (what === 'ask')
      await this.deps.run(this.deps.helper, ['ask', permission])
    else if (what === 'open')
      await this.deps.run('/usr/bin/open', [PERMISSION_TEXT[permission].pane])
    else
      return false
    await this.refresh()
    return true
  }

  rows(): PermissionRow[] {
    return PERMISSIONS.map((name) => {
      const { label, why, where } = PERMISSION_TEXT[name]
      const state = this.states?.[name]
      return { name, label, why, state, where: state === 'granted' ? undefined : where }
    })
  }
}

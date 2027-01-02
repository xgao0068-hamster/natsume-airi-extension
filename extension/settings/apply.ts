/** What the settings mean for the parts of the extension, and the steps of "how much she says". */
import type { DeskConfigPatch } from '../watch/settings'
import type { Values } from './store'

import { deskConfigSchema, MAX_APP_MODES, MAX_BOTS_CHARS } from '../shared/desk'
import { pickedApps } from '../shared/follow-apps'
import { effective } from './store'

/** The keys of the config of the watch process. */
export const DESK_CONFIG_KEYS: readonly string[] = Object.keys(deskConfigSchema.entries)

/** A key of the watch process whose setting is not `desktop.` and the same name. */
const OTHER_NAMES: Readonly<Record<string, string>> = { wechatQuiet: 'wechat.quiet', wechatCall: 'wechat.call', wechatNight: 'wechat.night', reminderAlert: 'reminders.alert', followApps: 'motion.followApps' }

export const settingOf = (key: string): string => OTHER_NAMES[key] ?? `desktop.${key}`

const clip = (text: unknown, chars: number): string => Array.from(String(text)).slice(0, chars).join('')

/**
 * Cuts a value as `natsume-desktop/remote.lua` does: the watch process refuses the whole config for one value
 * that is too long, and the file can be edited by hand.
 */
function fit(key: string, value: unknown): unknown {
  if (key === 'followApps')
    return Object.fromEntries(pickedApps(value as Record<string, string>).map(id => [id, 'on']))
  if (key === 'bedtime' || key === 'lunch' || key === 'dinner')
    return clip(value, 16)
  // The limit of the schema counts units, not characters.
  if (key === 'orcaBots')
    return String(value).slice(0, MAX_BOTS_CHARS)
  if (key === 'lineOverrides' || key === 'appModes') {
    let entries = Object.entries(value as Record<string, string>)
    entries = key === 'appModes'
      ? entries.filter(([id, mode]) => id.length <= 200 && ['quiet', 'normal', 'more'].includes(mode)).sort(([a], [b]) => a < b ? -1 : 1).slice(0, MAX_APP_MODES)
      : entries.filter(([name]) => name.length <= 64).map(([name, text]) => [name, clip(text, 100)])
    return Object.fromEntries(entries)
  }
  return value
}

/**
 * The settings of the watchers. A key that the file does not have is left out: the watch process takes its
 * default for it.
 */
export function deskConfig(all: Values): DeskConfigPatch {
  const out: Record<string, unknown> = {}
  for (const key of DESK_CONFIG_KEYS) {
    const setting = settingOf(key)
    if (Object.hasOwn(all, setting))
      out[key] = fit(key, effective(all, setting))
  }
  // With "跟着音乐动" off nothing of a browser is looked at.
  if (out.followApps !== undefined && effective(all, 'motion.followBeat') === false)
    out.followApps = {}
  return out as DeskConfigPatch
}

export type Activity = 'quiet' | 'normal' | 'lively'

export function motionChoice(all: Values) {
  return {
    activity: effective(all, 'motion.activity') as Activity,
    followBeat: effective(all, 'motion.followBeat') as boolean,
  }
}

export interface VoiceChoice { engine: 'fish' | 'sovits', vary: boolean, timeoutS: number }

export function voiceChoice(all: Values): VoiceChoice {
  return {
    engine: effective(all, 'voice.engine') as VoiceChoice['engine'],
    vary: effective(all, 'voice.vary') as boolean,
    timeoutS: effective(all, 'voice.timeout') as number,
  }
}

/** `L.TIERS` of `lines.lua`. `apply.test.ts` compares the two. */
export const TIERS: Readonly<Record<'quiet' | 'normal' | 'more', Readonly<Record<string, number | boolean>>>> = Object.freeze({
  quiet: { perHour: 1, meal: false, tea: false, days: false, season: false, nowPlaying: false, rain: false, glance: false },
  normal: { perHour: 3, meal: true, tea: true, days: true, season: true, nowPlaying: true, rain: true, glance: true },
  more: { perHour: 5, meal: true, tea: true, days: true, season: true, nowPlaying: true, rain: true, glance: true },
})

export type Tier = keyof typeof TIERS

/** The step that the switches fit, or `custom`. */
export function tierOf(all: Values): Tier | 'custom' {
  for (const name of ['normal', 'quiet', 'more'] as const) {
    const same = Object.entries(TIERS[name]).every(([key, value]) => {
      const now = effective(all, `desktop.${key}`) ?? (key === 'perHour' ? 3 : true)
      return now === value
    })
    if (same)
      return name
  }
  return 'custom'
}

/**
 * The keys that a change of the step sets. A switch that no side reads here (`nowPlaying`, `rain`, `glance`)
 * is written too: Hammerspoon reads the same file.
 */
export function tierChange(tier: Tier): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = { 'desktop.mode': tier }
  for (const [key, value] of Object.entries(TIERS[tier]))
    out[`desktop.${key}`] = value
  return out
}

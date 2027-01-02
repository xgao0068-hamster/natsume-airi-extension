/**
 * The settings of the watchers. They are the `desktop.*` settings of Hammerspoon, with the same names and
 * defaults. Hammerspoon sends them, and they are kept, so they hold while it is not running.
 */
import type { InferOutput } from 'valibot'

import type { deskConfigSchema } from '../shared/desk'

export type DeskConfigPatch = InferOutput<typeof deskConfigSchema>
export type DeskConfig = Required<{ [K in keyof DeskConfigPatch]: NonNullable<DeskConfigPatch[K]> }>

export const DEFAULT_CONFIG: Readonly<DeskConfig> = Object.freeze({
  greet: true,
  backAfter: 10,
  bedtime: '00:30',
  sitMinutes: 50,
  battery: true,
  net: true,
  meal: true,
  lunch: '11:30-13:30',
  dinner: '',
  tea: true,
  season: true,
  overdue: true,
  days: true,
  backFromOut: true,
  perHour: 3,
  speak: false,
  speakGreet: true,
  waitTyping: true,
  lineOverrides: {},
  meeting: true,
  focus: true,
  perApp: true,
  appModes: {
    'com.jetbrains.pycharm': 'quiet',
    'com.jetbrains.pycharm.ce': 'quiet',
    'com.microsoft.VSCode': 'quiet',
    'com.apple.dt.Xcode': 'quiet',
    'com.todesktop.230313mt0lfpxv': 'quiet',
    'dev.warp.Warp-Stable': 'quiet',
    'com.apple.Terminal': 'quiet',
    'com.googlecode.iterm2': 'quiet',
    'com.mitchellh.ghostty': 'quiet',
    'com.colliderli.iina': 'more',
    'com.bilibili.bilibiliPC': 'more',
  },
  volume: true,
  screen: true,
  osuMove: true,
  shellSeconds: 30,
  claudeWait: true,
  claudeSeconds: 60,
  downloads: true,
  shots: true,
  osuMaps: true,
  osuSummary: true,
  osuWrist: 40,
  focusMode: true,
  dayTally: true,
  keys: true,
  devices: false,
  wechat: true,
  wechatQuiet: true,
  wechatCall: true,
  wechatNight: true,
  reminderAlert: true,
  eventLead: 10,
  notice: true,
  noticeLate: 2,
  noticeErrors: 3,
  noticeTyping: true,
  fullscreenBubble: true,
  followApps: {},
  orcaBots: '',
})

/** The whole configuration that the sender has. What it leaves out is the default. */
export function fullConfig(patch: DeskConfigPatch): DeskConfig {
  const out = { ...DEFAULT_CONFIG } as Record<string, unknown>
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined)
      out[key] = value
  }
  return out as unknown as DeskConfig
}

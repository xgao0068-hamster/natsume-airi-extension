/**
 * What the settings page is told to draw. The page is `settings.html` of the plugin `natsume-settings`: it
 * draws only what the state has, so what is not here is not on the window.
 */
import type { PreviewChoice, PreviewStatus } from '../main/action-preview'
import type { SyncPanel } from '../sync/schedule'
import type { UsageView } from '../shared/usage'
import type { SettingItem } from './schema'
import type { Values } from './store'

import { PREVIEW_GROUPS } from '../main/preview-catalog'
import { LINE_TABLE } from '../watch/lines'
import { FOLLOW_APPS, pickedApps } from '../shared/follow-apps'
import lineLabels from './line-labels.json'
import pages from './pages.json'
import { settingItem } from './schema'
import { tierOf } from './apply'
import { effective } from './store'

interface PageSource {
  id: string
  title: string
  note: string
  category?: string
  /** `hs`: only Hammerspoon reads these rows. They are on the window while it listens. */
  groups: Array<{ id: string, name?: string, note?: string, sub?: boolean, fold?: boolean, hs?: boolean, entries: Array<string | { block: string }> }>
}

/** The blocks that are about this Mac only: the window marks them so. */
const LOCAL_BLOCKS: ReadonlySet<string> = new Set(['natsume.beats', 'natsume.scale', 'natsume.muted', 'natsume.hidden', 'voice.cache', 'keys', 'preview', 'usage'])

/** What the preview lists: the names that the page shows, and how long one play takes. */
const PREVIEW_LIST = Object.freeze({
  total: PREVIEW_GROUPS.reduce((sum, group) => sum + group.items.length, 0),
  groups: PREVIEW_GROUPS.map(group => ({ name: group.name, clips: group.items.map(({ id, label, ms }) => ({ name: id, label, ms })) })),
})

export const KEY_SERVICES = Object.freeze({ fish: 'fish-audio', deepseek: 'deepseek-api', soniox: 'soniox-api' })
export type KeyName = keyof typeof KEY_SERVICES

export interface KeyState {
  /** `undefined`: the keychain was not asked yet, or did not say. */
  stored?: boolean
  test?: 'ok' | 'bad' | 'net' | 'testing'
  note?: string
  bad?: boolean
}

/** What is not in `settings.json`. */
export interface PanelFacts {
  /** Null defers line updates while other settings and errors can still be shown. */
  lineAck?: number | null
  lineReceipts?: Record<string, number>
  beatStatus?: string
  /** What does not match the official app that runs, one line each. */
  airiCheck?: ReadonlyArray<{ id: string, name: string, effect: string }>
  scale: number
  muted: boolean
  hidden: boolean
  cache: string
  keys: Readonly<Partial<Record<KeyName, KeyState>>>
  files: { settings: string, logs: string, vocab?: string }
  errors: Readonly<Record<string, string>>
  page?: string
  /** Whether Hammerspoon is there to open its old panel. */
  oldPanel: boolean
  /** The rows of the voice page that the listen process gives. */
  listen?: Readonly<Record<string, unknown>>
  /** The sync of the shared preferences. */
  sync?: SyncPanel
  /** The count of use on this Mac. */
  usage?: UsageView
  /** The switches of the preview on this Mac, and what it does now. */
  preview?: PreviewChoice & { status: PreviewStatus }
}

/** The names of the applications that the default table of `desktop.appModes` has. */
const APP_NAMES: Readonly<Record<string, string>> = {
  'com.jetbrains.pycharm': 'PyCharm',
  'com.jetbrains.pycharm.ce': 'PyCharm CE',
  'com.microsoft.VSCode': 'VS Code',
  'com.apple.dt.Xcode': 'Xcode',
  'com.todesktop.230313mt0lfpxv': 'Cursor',
  'dev.warp.Warp-Stable': 'Warp',
  'com.apple.Terminal': 'Terminal',
  'com.googlecode.iterm2': 'iTerm',
  'com.mitchellh.ghostty': 'Ghostty',
  'com.colliderli.iina': 'IINA',
  'com.bilibili.bilibiliPC': '哔哩哔哩',
}

function row(key: string, item: SettingItem, value: unknown) {
  const { kind, label, help, min, max, unit, values, labels, dim, placeholder } = item
  return { key, kind, label, help, min, max, unit, values, labels, dim, placeholder, value }
}

const retiredLines = new Set([
  'notice.rough',
  'notice.care.tired',
  'notice.care.upset',
  'notice.care.unwell',
  'notice.care.stress',
  'notice.care.sleep',
])

export function lineList(overrides: Readonly<Record<string, string>>) {
  const labels = lineLabels as Record<string, string>
  // A retired line is not shown. Its text, if you changed it, stays in the file.
  return LINE_TABLE.filter(([key]) => !retiredLines.has(key)).map(([key, text]) => {
    const own = overrides[key]
    const label = labels[key] ?? key
    return { key, label, default: text, text: own !== undefined && own !== '-' ? own : text, off: own === '-' }
  })
}

export function panelState(all: Values, facts: PanelFacts) {
  const kinds: Record<string, string> = {}
  const localNames: string[] = []
  const built = (pages as PageSource[]).map(page => ({
    ...page,
    groups: page.groups.filter(group => !group.hs || facts.oldPanel).map((group) => {
      const items: ReturnType<typeof row>[] = []
      const entries: Array<{ key?: string, block?: string, localOnly?: boolean }> = []
      for (const entry of group.entries) {
        if (typeof entry === 'string') {
          const item = settingItem(entry)
          if (!item)
            continue
          kinds[entry] = item.kind
          items.push(row(entry, item, effective(all, entry)))
          entries.push({ key: entry })
        }
        else if (entry.block !== 'hs.panel' || facts.oldPanel) {
          entries.push({ block: entry.block, localOnly: LOCAL_BLOCKS.has(entry.block) || undefined })
        }
      }
      return { ...group, items, entries }
    }).filter(group => group.entries.length > 0),
  })).filter(page => page.groups.length > 0)

  const modes = effective(all, 'desktop.appModes') as Record<string, string>
  const followed = pickedApps(effective(all, 'motion.followApps') as Record<string, string>)
  const keys = Object.fromEntries((Object.keys(KEY_SERVICES) as KeyName[]).map((name) => {
    const key = facts.keys[name] ?? {}
    return [name, { service: KEY_SERVICES[name], stored: key.stored === true, known: key.stored !== undefined, test: key.test, note: key.note, bad: key.bad }]
  }))

  return {
    /** The page leaves out what is true only of the window of Hammerspoon. */
    airi: true,
    lineAck: facts.lineAck,
    lineReceipts: facts.lineReceipts,
    natsume: { beatStatus: facts.beatStatus, scale: facts.scale, muted: facts.muted, hidden: facts.hidden },
    voice: { cache: facts.cache },
    motion: { followBeat: effective(all, 'motion.followBeat') !== false, apps: FOLLOW_APPS.map(({ id, name }) => ({ id, name, on: followed.includes(id) })) },
    desktop: {
      tier: tierOf(all),
      perApp: effective(all, 'desktop.perApp'),
      apps: Object.entries(modes).map(([id, mode]) => ({ id, name: APP_NAMES[id] ?? id, mode, here: true })).sort((a, b) => a.name.localeCompare(b.name)),
      /** An application is picked in a file dialog: the page shows a button for it. */
      pick: true,
      lines: lineList(effective(all, 'desktop.lineOverrides') as Record<string, string> ?? {}),
    },
    keys,
    /** Only with the item `listen`: the rows of the voice page. */
    listen: facts.listen,
    sync: facts.sync,
    usage: facts.usage,
    preview: facts.preview && { list: PREVIEW_LIST, ...facts.preview },
    files: facts.files,
    errors: facts.errors,
    airiCheck: facts.airiCheck?.map(({ name, effect }) => ({ name, effect })) ?? [],
    settingConflicts: {},
    page: facts.page,
    kinds,
    pages: built,
    localNames,
  }
}
export type PanelState = ReturnType<typeof panelState>

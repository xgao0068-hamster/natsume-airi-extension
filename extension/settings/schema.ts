/**
 * The settings of `settings.json`: the same keys, kinds, ranges, and defaults as the declarations of the
 * Hammerspoon plugins (`schema.test.ts` compares the two while the plugins are there).
 */
import schema from './schema.json'

export type SettingKind = 'bool' | 'int' | 'num' | 'enum' | 'text' | 'str' | 'map'

export interface SettingItem {
  kind: SettingKind
  /** The place of the key in the file: `rank`, then `order`. */
  rank: number
  order: number
  /** A key without a label is not a row of the window. */
  label?: string
  help?: string
  min?: number
  max?: number
  unit?: string
  values?: string[]
  labels?: Record<string, string>
  /** The key of the switch that this row depends on. */
  dim?: string
  placeholder?: string
  default?: unknown
}

export const SETTINGS = schema as unknown as Readonly<Record<string, SettingItem>>

export function settingItem(key: string): SettingItem | undefined {
  return Object.hasOwn(SETTINGS, key) ? SETTINGS[key] : undefined
}

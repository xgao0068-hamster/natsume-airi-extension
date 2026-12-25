/** Whether a value fits a setting. The port of `S.check` of `core/settings.lua`, with the same messages. */
import type { SettingItem } from './schema'

export type Checked = { ok: true, value: unknown } | { ok: false, why: string }

const good = (value: unknown): Checked => ({ ok: true, value })
const bad = (why: string): Checked => ({ ok: false, why })

export function checkSetting(item: SettingItem, value: unknown): Checked {
  switch (item.kind) {
    case 'num':
    case 'int': {
      let number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
      if (!Number.isFinite(number))
        return bad('要填数字。')
      if (item.kind === 'int')
        number = Math.floor(number + 0.5)
      if (number < (item.min ?? -Infinity) || number > (item.max ?? Infinity))
        return bad(`要在 ${item.min} 到 ${item.max} ${item.unit ?? ''}之间。`)
      return good(number)
    }
    case 'bool':
      return good(value === true || value === 'true' || value === 'on')
    case 'text':
      return good(String(value ?? '').trim())
    case 'str': {
      const text = String(value ?? '').trim()
      return text === '' ? bad('不能空着。') : good(text)
    }
    case 'enum':
      return item.values?.includes(value as string) ? good(value) : bad(`只能选 ${(item.values ?? []).join(' / ')}`)
    case 'map': {
      if (typeof value !== 'object' || value === null || Array.isArray(value))
        return bad('要是「名字 → 内容」的一张表。')
      const out: Record<string, string> = {}
      for (const [key, entry] of Object.entries(value)) {
        const name = key.trim()
        const text = String(entry ?? '').trim()
        if (name !== '' && text !== '')
          out[name] = text
      }
      return good(out)
    }
  }
}

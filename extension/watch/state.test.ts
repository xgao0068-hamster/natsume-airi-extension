import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { LEGACY_DOMAIN, LEGACY_PREFIX, mergeLegacy, parseStored, STATE_KEYS } from './state'
import { isActivation, parseBattery } from './system'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'hammerspoon')

describe('what the watchers keep', () => {
  it('reads the days where Hammerspoon keeps them', async () => {
    expect((await readFile(join(root, 'core', 'bundle-id.txt'), 'utf8')).trim()).toBe(LEGACY_DOMAIN)
    const sources = await Promise.all(['unlock', 'sitting', 'meal', 'touch', 'notice'].map(name => readFile(join(root, 'plugins', 'natsume-desktop', 'watch', `${name}.lua`), 'utf8')))
    for (const key of STATE_KEYS) {
      const [first, rest] = key.split('.')
      // `meal.lunch` is built as `"meal." .. key`.
      expect(sources.some(source => source.includes(rest === undefined ? `"${first}"` : `"${first}."`)), key).toBe(true)
    }
    expect(LEGACY_PREFIX).toBe('zhimo.natsume-desktop.')
  })

  it('takes the newer day of the two, and ignores what is no date', async () => {
    const stored = parseStored(JSON.stringify({ state: { greetDay: '2026-11-01', bedDay: '2026-11-05' } }))
    const legacy: Record<string, string> = { greetDay: '2026-11-02\n', bedDay: '2026-11-01', teaDay: 'SENTINEL' }
    const read: string[] = []
    await mergeLegacy(stored, async (domain, key) => {
      read.push(`${domain} ${key}`)
      if (key.endsWith('dinner'))
        throw new Error('no such key')
      return legacy[key.slice(LEGACY_PREFIX.length)]
    })
    expect(stored.state).toEqual({ greetDay: '2026-11-02', bedDay: '2026-11-05' })
    // And the two of the second line of the morning: `overdueSaid` and `daysSaid`.
    expect(read).toHaveLength(STATE_KEYS.length + 2)
    expect(read.every(line => line.startsWith(`${LEGACY_DOMAIN} ${LEGACY_PREFIX}`))).toBe(true)
  })

  it('starts with the defaults from a missing or a broken file', () => {
    for (const text of [undefined, '', '{', 'null', '{"state":{"greetDay":5},"config":{"perHour":"many"}}'])
      expect(parseStored(text), String(text)).toEqual({ state: {}, config: {} })
  })

  it('keeps the settings', () => {
    expect(parseStored('{"state":{},"config":{"greet":false}}').config).toEqual({ greet: false })
  })
})

describe('what is read from the system', () => {
  it('reads the battery of pmset, and nothing on a Mac without one', () => {
    const text = 'Now drawing from \'Battery Power\'\n -InternalBattery-0 (id=1)\t19%; discharging; 1:02 remaining present: true\n'
    expect(parseBattery(text)).toEqual({ percent: 19, onPower: false })
    expect(parseBattery(text.replace('Battery Power', 'AC Power'))).toEqual({ percent: 19, onPower: true })
    expect(parseBattery('Now drawing from \'AC Power\'\n')).toBeUndefined()
  })

  it('reads only that an application came to the front', () => {
    expect(isActivation('{"kind":"activated","name":"SENTINEL"}')).toBe(true)
    expect(isActivation('{"kind":"launched","name":"SENTINEL"}')).toBe(false)
    expect(isActivation('not json')).toBe(false)
  })
})

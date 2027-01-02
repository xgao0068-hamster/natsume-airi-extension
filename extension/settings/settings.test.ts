import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { safeParse } from 'valibot'
import { afterEach, describe, expect, it } from 'vitest'

import { deskConfigSchema } from '../shared/desk'
import { DEFAULT_CONFIG } from '../watch/settings'
import { DESK_CONFIG_KEYS, TIERS, deskConfig, settingOf, tierChange, tierOf, voiceChoice } from './apply'
import lineLabels from './line-labels.json'
import pages from './pages.json'
import { panelState } from './panel'
import { settingItem, SETTINGS } from './schema'
import type { SettingItem } from './schema'
import { changeSettings, effective, formatSettings, readSettings } from './store'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const hammerspoon = join(root, 'extension', 'legacy-fixtures')

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })))
})

async function file(text?: string): Promise<{ path: string }> {
  const folder = await mkdtemp(join(tmpdir(), 'natsume-settings-'))
  folders.push(folder)
  const path = join(folder, 'settings.json')
  if (text !== undefined)
    await writeFile(path, text)
  return { path }
}

const rows = (pages as Array<{ groups: Array<{ entries: Array<string | { block: string }> }> }>)
  .flatMap(page => page.groups.flatMap(group => group.entries))
  .filter((entry): entry is string => typeof entry === 'string')

/** A value that is allowed and is not the default. */
function other(item: SettingItem): unknown {
  switch (item.kind) {
    case 'bool': return item.default !== true
    case 'int':
    case 'num': return item.default === item.max ? item.min : item.max
    case 'enum': return item.values!.find(value => value !== item.default)
    case 'map': return { 'com.example.app': 'quiet' }
    default: return item.default === '07:00' ? '08:00' : '07:00'
  }
}

describe('each row of the window', () => {
  it('has rows', () => {
    expect(rows.length).toBeGreaterThan(70)
    expect(new Set(rows).size).toBe(rows.length)
  })

  it.each(rows)('%s: a change is written and reaches the side that reads it', async (key) => {
    const item = settingItem(key)!
    expect(item.label, 'a row has a label').toBeTruthy()
    const value = other(item)
    const settings = await file('{}')
    const done = await changeSettings(settings, { [key]: value })
    expect(done).toMatchObject({ ok: true })
    // What Hammerspoon reads with its watch of the file.
    const written = await readSettings(settings)
    expect(written?.[key]).toEqual(value)
    const short = key.replace(/^desktop\./, '')
    const desk = DESK_CONFIG_KEYS.find(name => settingOf(name) === key)
    if (desk !== undefined) {
      const config = deskConfig(written!)
      expect((config as Record<string, unknown>)[desk]).toEqual(value)
      expect(safeParse(deskConfigSchema, config).success, 'the watch process takes it').toBe(true)
    }
    // The switch of reading the answers stays in the main layer: the voice process does not read it.
    if (key.startsWith('voice.') && key !== 'voice.readChat')
      expect(voiceChoice(written!)[key === 'voice.timeout' ? 'timeoutS' : short.replace('voice.', '') as 'engine']).toEqual(value)
    // Back to the default: the line leaves the file.
    await changeSettings(settings, { [key]: item.default })
    expect(Object.keys((await readSettings(settings))!).filter(name => name !== 'description')).toEqual([])
  })
})

describe('the schema', () => {
  it('has the keys, kinds, ranges, and places of the inventory of Hammerspoon', async () => {
    const manifest = JSON.parse(await readFile(join(hammerspoon, 'plugins', 'natsume-settings', 'settings-manifest.json'), 'utf8')) as { unchanged: Record<string, Record<string, unknown>> }
    expect(Object.keys(SETTINGS).sort()).toEqual([...Object.keys(manifest.unchanged), 'motion.activity', 'motion.followBeat', 'motion.followApps', 'voice.readChat', 'reply.chinese', 'desktop.fullscreenBubble', 'desktop.orcaBots'].sort())
    for (const [key, known] of Object.entries(manifest.unchanged)) {
      const item = settingItem(key)!
      expect([key, item.kind, item.rank, item.order]).toEqual([key, known.kind, known.rank, known.order])
      // A key that no side reads has no range here, and is never written from the window.
      if (item.label) {
        expect([key, item.min, item.max]).toEqual([key, known.min, known.max])
      }
    }
  })

  it('has the defaults of the watch process for what the watch process reads', () => {
    for (const key of DESK_CONFIG_KEYS) {
      const item = settingItem(settingOf(key))
      // A key without a setting of its name would never get a change from the window.
      expect(item, key).toBeDefined()
      if (item?.default !== undefined)
        expect([key, item.default]).toEqual([key, (DEFAULT_CONFIG as unknown as Record<string, unknown>)[key]])
    }
  })

  it('has the texts of the lines and the steps of lines.lua', async () => {
    const lua = await readFile(join(hammerspoon, 'plugins', 'natsume-desktop', 'lines.lua'), 'utf8')
    const table = lua.slice(lua.indexOf('L.LINES = {'))
    for (const [key, label] of Object.entries(lineLabels))
      expect(table, key).toMatch(new RegExp(`\\{ *"${key.replaceAll('.', '\\.')}", *"${label.replaceAll(/[$()*+.?[\\\]^{|}]/g, '\\$&')}"`))
    for (const [name, values] of Object.entries(TIERS)) {
      const line = new RegExp(`^ {2}${name} *= \\{([^}]*)\\}`, 'm').exec(lua)?.[1]
      const inLua = Object.fromEntries([...line!.matchAll(/(\w+) = (\w+)/g)].map(([, key, value]) => [key, value === 'true' ? true : value === 'false' ? false : Number(value)]))
      expect(inLua, name).toEqual(values)
    }
  })

  it('has a drawing in the page for each block of the window', async () => {
    const page = await readFile(join(root, 'extension', 'settings', 'window', 'page', 'settings.html'), 'utf8')
    const blocks = (pages as Array<{ groups: Array<{ entries: Array<string | { block: string }> }> }>)
      .flatMap(entry => entry.groups.flatMap(group => group.entries))
      .flatMap(entry => typeof entry === 'string' ? [] : [entry.block])
    for (const block of blocks)
      expect(page, block).toContain(`case '${block}':`)
    // What no side reads any more is not on the window.
    for (const gone of ['update', 'sync', 'launcher.alias', 'chat.read', 'roam.home', 'natsume.stayDesktop'])
      expect(blocks).not.toContain(gone)
    // The preview is the last thing of the page of her looks (PRO-1633).
    const look = (pages as Array<{ id: string, groups: Array<{ entries: Array<string | { block: string }> }> }>).find(page => page.id === 'look')!
    expect(look.groups.at(-1)!.entries).toEqual([{ block: 'preview' }])
  })
})

describe('the file', () => {
  it('keeps the description first, the order of the declarations, and keys that nobody here knows', () => {
    const text = formatSettings({ 'zz.unknown': 1, 'desktop.tea': false, 'voice.vary': false, 'description': 'x' })
    expect(text).toBe('{\n  "description": "x",\n  "voice.vary": false,\n  "desktop.tea": false,\n  "zz.unknown": 1\n}\n')
  })

  it('changes only the key that is asked for', async () => {
    const settings = await file('{"description":"x","zz.unknown":{"a":1},"desktop.tea":false}')
    await changeSettings(settings, { 'desktop.meal': false })
    expect(await readSettings(settings)).toEqual({ 'description': 'x', 'zz.unknown': { a: 1 }, 'desktop.tea': false, 'desktop.meal': false })
  })

  it('never writes over a file that cannot be read', async () => {
    const settings = await file('{ "desktop.tea": false,')
    expect(await changeSettings(settings, { 'desktop.meal': false })).toMatchObject({ ok: false })
    expect(await readFile(settings.path, 'utf8')).toBe('{ "desktop.tea": false,')
  })

  it('refuses a value that does not fit, with the message of Hammerspoon, and writes nothing', async () => {
    const settings = await file('{}')
    expect(await changeSettings(settings, { 'desktop.perHour': 31 })).toEqual({ ok: false, why: '要在 1 到 30 句之间。' })
    expect(await changeSettings(settings, { 'voice.engine': 'none' })).toMatchObject({ ok: false })
    expect(await changeSettings(settings, { 'no.such': 1 })).toMatchObject({ ok: false })
    expect(await readFile(settings.path, 'utf8')).toBe('{}')
  })

  it('reads the file under its old name, and writes the new one', async () => {
    const settings = await file()
    const old = join(dirname(settings.path), 'old.json')
    await writeFile(old, '{"desktop.tea":false}')
    await changeSettings({ path: settings.path, read: old }, { 'desktop.meal': false })
    expect(await readSettings(settings)).toMatchObject({ 'desktop.tea': false, 'desktop.meal': false })
    expect(await readFile(old, 'utf8')).toBe('{"desktop.tea":false}')
  })

  it('takes the default for a value in the file that does not fit', () => {
    expect(effective({ 'desktop.perHour': 'many' }, 'desktop.perHour')).toBe(3)
  })
})

describe('what the watch process is given', () => {
  it('cuts what is too long, so one value does not lose the whole config', () => {
    const config = deskConfig({
      'desktop.bedtime': 'x'.repeat(200),
      'desktop.lineOverrides': { back: 'x'.repeat(500) },
      'desktop.appModes': { 'com.example.app': 'loud', 'com.example.other': 'more' },
    })
    expect(config.bedtime).toHaveLength(16)
    expect(config.lineOverrides?.back).toHaveLength(100)
    expect(config.appModes).toEqual({ 'com.example.other': 'more' })
    expect(safeParse(deskConfigSchema, config).success).toBe(true)
  })
})

describe('how much she says', () => {
  it('sets every switch of the step, and tells which step the switches fit', async () => {
    const settings = await file('{}')
    expect(tierOf({})).toBe('normal')
    await changeSettings(settings, tierChange('quiet'))
    const quiet = (await readSettings(settings))!
    expect(tierOf(quiet)).toBe('quiet')
    expect(deskConfig(quiet)).toMatchObject({ perHour: 1, meal: false, tea: false, season: false })
    await changeSettings(settings, tierChange('normal'))
    expect(Object.keys((await readSettings(settings))!).filter(name => name !== 'description')).toEqual([])
  })
})

describe('what the page is told', () => {
  const facts = { scale: 1, muted: false, hidden: false, cache: '0 KB · 0 句', keys: {}, files: { settings: '~/settings.json', logs: '~/logs' }, errors: {}, oldPanel: false }

  it('leaves out the entry of the old panel while Hammerspoon does not listen', () => {
    const block = (oldPanel: boolean) => JSON.stringify(panelState({}, { ...facts, oldPanel }).pages).includes('hs.panel')
    expect([block(false), block(true)]).toEqual([false, true])
  })

  it('gives one line for each item that does not match the official app', () => {
    expect(panelState({}, facts).airiCheck).toEqual([])
    const airiCheck = [{ id: 'chat-button', name: '名字', effect: '影响。' }]
    expect(panelState({}, { ...facts, airiCheck }).airiCheck).toEqual([{ name: '名字', effect: '影响。' }])
  })

  it('has the rows that only Hammerspoon reads while it listens', () => {
    const keys = (oldPanel: boolean) => panelState({}, { ...facts, oldPanel }).pages.flatMap(page => page.groups.flatMap(group => group.items.map(item => item.key)))
    const hsOnly = keys(true).filter(key => !keys(false).includes(key))
    expect(hsOnly.sort()).toEqual(['desktop.days', 'desktop.menubar', 'desktop.overdue', 'listen.appFuzz', 'listen.appFuzzGap'])
    // An event by voice is made by the extension: only here can you change these after Hammerspoon.
    expect(keys(false)).toEqual(expect.arrayContaining(['reminders.eventAlert', 'reminders.eventMinutes']))
  })

  it('leaves the six retired lines out of the table, also after edits or disabling a line', () => {
    const overrides = { 'notice.care.tired': '休息一下', 'notice.rough': '-', 'notice.late': '说过累' }
    const state = panelState({ 'desktop.lineOverrides': overrides }, facts)
    const lines = state.desktop.lines
    const retired = ['notice.rough', 'notice.care.tired', 'notice.care.upset', 'notice.care.unwell', 'notice.care.stress', 'notice.care.sleep']
    expect(lines.filter(line => retired.includes(line.key))).toEqual([])
    for (const { key, label } of lines)
      expect(label).toBe(lineLabels[key as keyof typeof lineLabels])
    expect(lines).toHaveLength(Object.keys(lineLabels).length - retired.length)
    const items = state.pages.flatMap(page => page.groups.flatMap(group => group.items))
    expect(items.find(item => item.key === 'desktop.focusMode')?.help).toContain('到点问你做到哪儿了')
  })

  it('gives every row the value of now', () => {
    const state = panelState({ 'desktop.sitMinutes': 90 }, facts)
    const items = state.pages.flatMap(page => page.groups.flatMap(group => group.items))
    expect(items.find(item => item.key === 'desktop.sitMinutes')?.value).toBe(90)
    expect(items.find(item => item.key === 'voice.timeout')?.value).toBe(8)
  })
})

it('keeps motion independent of speech and preserves legacy settings on reload', async () => {
  const path = await file()
  expect(effective({}, 'motion.activity')).toBe('normal')
  expect(effective({}, 'motion.followBeat')).toBe(true)
  expect((await changeSettings(path, { 'motion.activity': 'fast' })).ok).toBe(false)
  expect(effective({ 'motion.followBeat': 'false' }, 'motion.followBeat')).toBe(false)
  const values = { 'motion.activity': 'quiet', 'motion.followBeat': false, 'roam.enabled': true }
  expect((await changeSettings(path, values)).ok).toBe(true)
  await changeSettings(path, tierChange('more'))
  expect(await readSettings(path)).toMatchObject(values)
  await changeSettings(path, { 'motion.activity': 'normal', 'motion.followBeat': true })
  const after = (await readSettings(path))!
  expect(Object.keys(after)).not.toContain('motion.followBeat')
  expect(Object.keys(after)).not.toContain('motion.activity')
  expect(tierOf(after)).toBe('more')
})

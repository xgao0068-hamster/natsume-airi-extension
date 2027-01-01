import type { DeskItem } from '../shared/desk'
import type { MenuWorld, OwnMenuPorts } from './own-menu'

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { DOT_COLOURS, OwnMenu, stepScale, QUIET_TEXT, TRAY } from './own-menu'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const RUNNING: DeskItem[] = ['menu', 'sitting', 'study']

function menu(options: { world?: Partial<MenuWorld>, listens?: boolean, values?: Record<string, unknown>, scale?: number } = {}) {
  const done: unknown[][] = []
  const note = (name: string) => (...args: unknown[]) => void done.push([name, ...args])
  const world: MenuWorld = { hidden: false, muted: false, studying: false, meeting: false, appQuiet: false, quiet: false, ...options.world }
  const ports: OwnMenuPorts = {
    home: '/home/user',
    world: () => world,
    listens: () => options.listens ?? false,
    scale: () => options.scale ?? 1,
    size: note('size'),
    mute: note('mute'),
    hide: note('hide'),
    chat: note('chat'),
    settings: note('settings'),
    choose: note('choose'),
    tea: note('tea'),
    study: note('study'),
    open: note('open'),
  }
  const own = new OwnMenu(ports)
  own.settingsRead(options.values ?? {})
  return { own, done, world }
}

const names = (own: OwnMenu, running = RUNNING) => own.compose(undefined, running)!.items.map(row => 'id' in row ? row.id : '-')

describe('the menu that the extension owns', () => {
  it('waits for the settings', () => {
    const own = new OwnMenu({} as OwnMenuPorts)
    expect(own.ready).toBe(false)
    expect(own.compose(undefined, RUNNING)).toBeUndefined()
  })

  it('is drawn without Hammerspoon, with the list of the file', () => {
    const { own } = menu()
    own.fileRead('{"菜单":["settings","-","tea","study"]}')
    expect(own.compose(undefined, RUNNING)).toEqual({
      shown: true,
      items: [{ id: 'settings', name: '设置', checked: false }, { sep: true }, { id: 'tea', name: '喝茶', checked: false }, { id: 'study:25', name: '专注 25 分钟', checked: false }],
      tip: '夏目',
      icon: true,
      own: true,
    })
  })

  it('leaves out what no watcher can do now', () => {
    const { own } = menu()
    expect(names(own)).toEqual(expect.arrayContaining(['tea', 'study:25']))
    expect(names(own, ['menu'])).not.toContain('tea')
    expect(names(own, ['menu'])).not.toContain('study:25')
    expect(own.run('tea', ['menu'])).toBe(false)
  })

  it('has "always listening" only when the extension hears you', () => {
    expect(names(menu().own)).not.toContain('wake:on')
    const heard = menu({ listens: true, values: { 'listen.wake': true } })
    expect(names(heard.own)).toContain('wake:off')
    expect(names(menu({ listens: true, values: { 'listen.wake': false } }).own)).toContain('wake:on')
  })

  it('goes with the switch of the menu bar', () => {
    expect(menu({ values: { 'desktop.menubar': false } }).own.compose(undefined, RUNNING)!.shown).toBe(false)
  })

  it('has the dot of the first state that holds, as `L.trayState`', () => {
    const word = (world: Partial<MenuWorld>) => {
      const drawn = menu({ world }).own.compose(undefined, RUNNING)!
      return [drawn.tip, drawn.dot]
    }
    expect(word({})).toEqual(['夏目', undefined])
    expect(word({ quiet: true })).toEqual([`夏目 · ${QUIET_TEXT}`, DOT_COLOURS.muted])
    expect(word({ appQuiet: true })).toEqual(['夏目 · 不打扰', DOT_COLOURS.muted])
    expect(word({ hidden: true, appQuiet: true })).toEqual(['夏目 · 藏着', DOT_COLOURS.faint])
    expect(word({ studying: true, hidden: true })).toEqual(['夏目 · 专注中', DOT_COLOURS.accent])
    expect(word({ meeting: true, studying: true })).toEqual(['夏目 · 开会中', DOT_COLOURS.warn])
  })

  it('takes its colours from the tokens of the design', async () => {
    const tokens = JSON.parse(await readFile(join(root, 'extension', 'design', 'tokens.json'), 'utf8')) as { color: { dark: Record<string, unknown> } }
    for (const [, , name] of TRAY) {
      const token = tokens.color.dark[name]
      const value = typeof token === 'string' ? token : (token as Record<string, string>).$value ?? (token as Record<string, string>).value
      expect(value!.toLowerCase(), name).toBe(DOT_COLOURS[name])
    }
  })

  it('carries out each pick', () => {
    const { own, done } = menu({ listens: true })
    for (const command of ['mute', 'show', 'chat', 'settings', 'tea', 'study:25', 'studyStop', 'mode:quiet', 'wake:on', 'open:https://example.com'])
      expect(own.run(command, RUNNING), command).toBe(true)
    expect(done).toEqual([
      ['mute', true],
      ['hide', false],
      ['chat'],
      ['settings'],
      ['tea'],
      ['study', 25],
      ['study', undefined],
      ['choose', 'desktop.mode', 'quiet'],
      ['choose', 'listen.wake', true],
      ['open', ['https://example.com']],
    ])
  })

  it('changes the size by a step, calls her out, and stays in the range', () => {
    const { own, done } = menu({ scale: 2 })
    own.run('bigger', RUNNING)
    own.run('smaller', RUNNING)
    own.run('reset', RUNNING)
    expect(done).toEqual([['hide', false], ['size', 2], ['hide', false], ['size', 1.75], ['hide', false], ['size', 1]])
    expect(stepScale(0.5, -1)).toBe(0.5)
  })

  it('writes no setting before the settings were read', () => {
    const done: unknown[] = []
    const own = new OwnMenu({ home: '/home/user', listens: () => true, choose: () => void done.push('choose') } as unknown as OwnMenuPorts)
    expect(own.run('mode:more', RUNNING)).toBe(false)
    expect(own.run('wake:on', RUNNING)).toBe(false)
    expect(done).toEqual([])
  })

  it('gives back a pick that only Hammerspoon can carry out', () => {
    const { own, done } = menu()
    for (const command of ['quit', 'edge:on', 'top', 'gesture:挥手', 'wake:on'])
      expect(own.run(command, RUNNING), command).toBe(false)
    expect(done).toEqual([])
  })
})

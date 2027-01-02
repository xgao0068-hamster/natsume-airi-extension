/**
 * The items of the menu of her head. The cases of `menu_spec.lua` that they replace are listed in
 * `docs/hammerspoon-move-own-menu.md` of the tag `hammerspoon-last`.
 */
import type { BuildInput, MenuRow, MenuState } from './menu-items'

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { buildMenu, decodeEntries, DEFAULT_ENTRIES, menuAction, openArgs, TIER_NAMES } from './menu-items'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const state = (patch: Partial<MenuState> = {}): MenuState => ({ muted: false, hidden: false, studying: false, tier: 'normal', ...patch })

/** The items as built when the extension can do all that it knows. */
const build = (entries: BuildInput['entries'], patch: Partial<MenuState> = {}, rest: Partial<BuildInput> = {}): MenuRow[] =>
  buildMenu({ entries, state: state(patch), runs: command => menuAction(command, '/home/user') !== undefined, sender: [], ...rest })

const ids = (rows: MenuRow[]): string[] => rows.map(row => 'id' in row ? row.id : '-')
const first = (rows: MenuRow[]) => rows[0] as Extract<MenuRow, { id: string }>

describe('the list of the menu', () => {
  it('is in the order of the file, and an item that was removed is not shown', () => {
    expect(ids(build(['settings', 'bigger', 'hide']))).toEqual(['settings', 'bigger', 'hide'])
  })

  it('is the factory one without a list, with an empty one, or with a file that cannot be read', () => {
    // "edge" and "quit" are of Hammerspoon alone, and so is "wake" until the extension hears you.
    const own = ['bigger', 'smaller', 'mute', 'hide', 'tea', 'study:25', 'settings', '-', 'mode:quiet', 'mode:normal', 'mode:more']
    for (const text of [undefined, '', 'not json', '{}', '{"菜单":"bigger"}', '{"菜单":[]}'])
      expect(ids(build(decodeEntries(text))), String(text)).toEqual(own)
  })

  it('is the list of the factory file', async () => {
    const text = await readFile(join(root, 'extension', 'legacy-fixtures', 'plugins', 'natsume-desktop', 'context-menu.json'), 'utf8')
    expect(decodeEntries(text)).toEqual([...DEFAULT_ENTRIES])
  })

  it('reads an item of your own with each of its keys, and drops what is no item', () => {
    const text = JSON.stringify({ '菜单': [{ '名字': ' 长一点 ', '命令': ' study:50 ' }, { name: 'a', cmd: 'tea' }, { name: 'b', command: 'chat' }, 3, null, 'hide'] })
    expect(decodeEntries(text)).toEqual([{ name: '长一点', command: 'study:50' }, { name: 'a', command: 'tea' }, { name: 'b', command: 'chat' }, 'hide'])
  })

  it('shows "always listening" as on or off while the extension hears you, and sends the other', () => {
    expect(first(build(['wake'], { wake: true }))).toEqual({ id: 'wake:off', name: '一直在听', checked: true })
    expect(first(build(['wake'], { wake: false }))).toEqual({ id: 'wake:on', name: '一直在听', checked: false })
  })

  it('shows "always listening" with its state as Hammerspoon sends it, and not without Hammerspoon', () => {
    for (const row of [{ id: 'wake:off', name: '一直在听', checked: true }, { id: 'wake:on', name: '一直在听', checked: false }])
      expect(build(['wake'], {}, { sender: [row], runs: () => false })).toEqual([row])
    expect(build(['wake'])).toEqual([])
  })

  it('changes its words with the state of the sound and of the study time', () => {
    expect(first(build(['mute']))).toEqual({ id: 'mute', name: '静音', checked: false })
    expect(first(build(['mute'], { muted: true }))).toEqual({ id: 'unmute', name: '出声', checked: false })
    expect(first(build(['study']))).toEqual({ id: 'study:25', name: '专注 25 分钟', checked: false })
    expect(first(build(['study'], { studying: true }))).toEqual({ id: 'studyStop', name: '结束专注', checked: false })
  })

  it('takes an item written as its command, and the same item only once', () => {
    const sender = [{ id: 'wake:off', name: '一直在听', checked: true }]
    expect(ids(build(['unmute', 'study:25', 'wake:on', 'mute', 'wake'], {}, { sender }))).toEqual(['mute', 'study:25', 'wake:off'])
  })

  it('names the three steps of how much she says, and ticks the one of now', () => {
    const rows = build(['mode:quiet', 'mode:normal', 'mode:more'], { tier: 'more' })
    expect(rows.map(row => 'id' in row && [row.name, row.checked])).toEqual([[TIER_NAMES.quiet, false], [TIER_NAMES.normal, false], [TIER_NAMES.more, true]])
    expect(Object.values(TIER_NAMES)).toEqual(['少说点', '平常', '多陪'])
  })

  it('has no line at the start, at the end, or twice, also around an item that is not shown', () => {
    expect(ids(build(['-', 'bigger', '-', '—', 'wake', '-', 'hide', '-']))).toEqual(['bigger', '-', 'hide'])
  })

  it('shows an item of your own that has a name and a command', () => {
    const rows = build([{ name: '长一点', command: 'study:50' }, { name: '没命令', command: '' }, { name: '', command: 'tea' }, 'hide'])
    expect(rows).toEqual([{ id: 'study:50', name: '长一点', checked: false }, { id: 'hide', name: '显示', checked: true }])
  })

  it('shows your own item that only Hammerspoon can do while Hammerspoon shows it', () => {
    const wave = { name: '挥手', command: 'gesture:挥手' }
    expect(build([wave])).toEqual([])
    expect(build([wave], {}, { sender: [{ id: 'gesture:挥手', name: '挥手', checked: false }] })).toEqual([{ id: 'gesture:挥手', name: '挥手', checked: false }])
  })

  it('skips a name that it does not know', () => {
    expect(ids(build(['bigger', '飞起来', 'toString', 'hide']))).toEqual(['bigger', 'hide'])
  })

  it('sends reset, and chat', () => {
    expect(ids(build(['reset', 'chat']))).toEqual(['reset', 'chat'])
  })

  it('takes "stay in front", "stay at the edge" and "quit" only as Hammerspoon shows them', () => {
    const sender = [{ id: 'desktop', name: '回桌面', checked: false }, { id: 'edge:on', name: '自动躲边', checked: false }, { id: 'quit', name: '退出', checked: false }]
    expect(build(['top', 'edge', 'quit'], {}, { sender })).toEqual(sender)
    expect(build(['desktop', 'top'], {}, { sender })).toEqual([sender[0]])
    expect(build(['top', 'edge', 'edge:on', 'quit'])).toEqual([])
  })

  it('shows "show" with a tick while she is shown, and without one while she is hidden', () => {
    expect(first(build(['hide'], { hidden: true }))).toEqual({ id: 'show', name: '显示', checked: false })
    expect(first(build(['hide']))).toEqual({ id: 'hide', name: '显示', checked: true })
    expect(ids(build(['show', 'hide', 'bigger'], { hidden: true }))).toEqual(['show', 'bigger'])
  })
})

describe('what a command of the menu asks for', () => {
  it('knows each command that it shows', () => {
    expect(['bigger', 'smaller', 'reset'].map(command => menuAction(command, ''))).toEqual([{ do: 'size', step: 1 }, { do: 'size', step: -1 }, { do: 'size', step: 0 }])
    expect(menuAction('study:25', '')).toEqual({ do: 'study', minutes: 25 })
    expect(menuAction('studyStop', '')).toEqual({ do: 'study' })
    expect(menuAction('mode:more', '')).toEqual({ do: 'tier', tier: 'more' })
    expect(menuAction('wake:off', '')).toEqual({ do: 'wake', on: false })
    expect(menuAction('open:~/Documents', '/home/user')).toEqual({ do: 'open', args: ['/home/user/Documents'] })
    for (const command of ['top', 'desktop', 'edge:on', 'quit', 'gesture:挥手', 'open:', 'study:', 'mode:loud', 'constructor'])
      expect(menuAction(command, ''), command).toBeUndefined()
  })

  it('opens an address, an application or a file', () => {
    const args = (target: string) => openArgs(target, '/home/user')
    expect(args('https://example.com/x')).toEqual(['https://example.com/x'])
    expect(args(' notes://open?vault=a ')).toEqual(['notes://open?vault=a'])
    expect(args('mailto:user@example.com')).toEqual(['mailto:user@example.com'])
    expect(args('/Applications/Example.app/')).toEqual(['-a', '/Applications/Example.app'])
    expect(args('~/Applications/Example.app')).toEqual(['-a', '/home/user/Applications/Example.app'])
    expect(args('Example')).toEqual(['-a', 'Example'])
    expect(args('~/Documents')).toEqual(['/home/user/Documents'])
    expect(args('/tmp/a b.pdf')).toEqual(['/tmp/a b.pdf'])
    expect(args('  ')).toBeUndefined()
    // It goes to `open` as an argument, so it cannot be an option of `open`.
    expect(args('-e')).toBeUndefined()
  })
})

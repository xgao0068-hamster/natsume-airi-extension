import type { Run } from '../settings/keys'
import type { PanelState } from '../settings/panel'
import type { SettingsActions, SettingsDeps, SettingsWindow } from './settings'

import { writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { LEGACY_NAMES } from '../sync/merge'
import { Settings, validSettingsPath } from './settings'
import { FakeClock, MemoryLogger } from './test-support'

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
})

/** A key of an example, to look for where it must not be. */
const KEY = 'sk-example-000000'

async function setup(options: { text?: string } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'natsume-window-'))
  cleanups.push(() => rm(folder, { recursive: true, force: true }))
  const path = join(folder, 'settings.json')
  await writeFile(path, options.text ?? '{}')
  const states: PanelState[] = []
  const runs: Array<{ file: string, args: readonly string[], input?: string }> = []
  const stored = new Map<string, string>()
  const run: Run = async (file, args, input) => {
    runs.push({ file, args, input })
    if (file.endsWith('osascript'))
      return { code: 0, stdout: `${KEY}\n` }
    if (args[0] === '-i') {
      stored.set(/-s "([^"]+)"/.exec(input!)![1]!, /-w "([^"]+)"/.exec(input!)![1]!)
      return { code: 0, stdout: '' }
    }
    if (args[0] === 'find-generic-password') {
      const key = stored.get(args[2]!)
      return key === undefined ? { code: 44, stdout: '' } : { code: 0, stdout: args.includes('-w') ? `${key}\n` : '' }
    }
    return { code: 0, stdout: '' }
  }
  let handlers: Parameters<SettingsDeps['createWindow']>[0] | undefined
  const window = { focused: 0, closed: 0, beats: [] as string[] }
  const deps: SettingsDeps = {
    statePath: join(folder, 'state', 'settings-state.json'),
    checkAssets: async () => true,
    createWindow: (given): SettingsWindow => {
      handlers = given
      return {
        push: state => states.push(state),
        beatStatus: status => window.beats.push(status),
        focus: () => window.focused++,
        close: () => {
          window.closed++
          given.closed()
        },
      }
    },
    run,
    get: async () => 200,
    cacheDir: join(folder, 'tts'),
    logsDir: join(folder, 'logs'),
    pickApp: async () => 'com.example.app',
  }
  const local = { scale: 1, muted: false, hidden: false }
  const calls = { desk: [] as unknown[], voice: [] as unknown[], published: [] as unknown[] }
  const actions: SettingsActions = {
    desk: config => calls.desk.push(config),
    voice: choice => calls.voice.push(choice),
    size: scale => (local.scale = scale),
    hidden: hidden => (local.hidden = hidden),
    muted: muted => (local.muted = muted),
    local: () => ({ ...local }),
    publish: (event) => {
      calls.published.push(event)
      return true
    },
    listening: () => true,
  }
  const logger = new MemoryLogger()
  const make = async () => {
    const settings = new Settings(deps, actions, logger)
    cleanups.push(() => settings.stop())
    await settings.start()
    await settings.idle()
    return settings
  }
  const settings = await make()
  const page = async (message: Record<string, unknown>) => {
    await settings.onPage(message)
    await settings.idle()
  }
  const written = async () => JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  return { folder, path, deps, actions, settings, make, states, runs, window, local, calls, logger, page, written, last: () => states.at(-1)!, handlers: () => handlers }
}

describe('the settings in the main layer', () => {
  it('merges a line against the latest file and rejects a stale edit of that line', async () => {
    const key = 'desktop.lineOverrides'
    const t = await setup({ text: JSON.stringify({ [key]: { back: '原句', event: '同步的新句' } }) })
    t.settings.setFile(t.path)
    const edit = { type: 'set', key, line: 'back', previous: '原句' }
    await t.page({ ...edit, value: { back: '改写', event: '旧句' } })
    expect((await t.written())[key]).toEqual({ back: '改写', event: '同步的新句' })
    await t.page({ ...edit, value: { back: '过时的改写' } })
    expect((await t.written())[key]).toEqual({ back: '改写', event: '同步的新句' })
    await t.page({ ...edit, previous: '改写', value: {} })
    expect((await t.written())[key]).toEqual({ event: '同步的新句' })
  })

  it('acknowledges queued line edits in order, including failed comparisons', async () => {
    const key = 'desktop.lineOverrides'
    const t = await setup({ text: JSON.stringify({ [key]: { back: '原句' } }) })
    t.settings.setFile(t.path)
    t.settings.open()
    const edit = (lineEdit: number, previous: string, value: Record<string, string>, afterLineEdit?: number) =>
      t.settings.onPage({ type: 'set', key, line: 'back', lineEdit, afterLineEdit, previous, value })
    await edit(1, '原句', { back: '改写' })
    await edit(2, '改写', { back: '-' }, 1)
    await t.settings.idle()
    expect((await t.written())[key]).toEqual({ back: '-' })
    expect(t.last().lineAck).toBe(2)
    await edit(3, '-', {})
    await t.settings.idle()
    expect((await t.written())[key]).toBeUndefined()
    await writeFile(t.path, JSON.stringify({ [key]: { back: '外部修改' } }))
    // An outside writer chose the same text as our failed first request.
    await edit(4, '改写', { back: '外部修改' })
    await edit(5, '外部修改', { back: '-' }, 4)
    await t.settings.idle()
    expect(t.last().lineAck).toBe(5)
    expect(t.last().errors[key]).toBeTruthy()
    expect((await t.written())[key]).toEqual({ back: '外部修改' })
  })

  it('confirms only the saved line still present when drawing its reply', async () => {
    const key = 'desktop.lineOverrides'
    const t = await setup({ text: JSON.stringify({ [key]: { back: '原句' } }) })
    t.settings.setFile(t.path)
    t.settings.open()
    await t.settings.idle()
    const edit = (lineEdit: number, previous: string, back: string) =>
      t.page({ type: 'set', key, line: 'back', lineEdit, previous, value: { back } })
    await edit(1, '原句', '甲')
    expect(t.last()).toMatchObject({ lineAck: 1, lineReceipts: { back: 1 } })
    t.settings.redraw()
    await t.settings.idle()
    expect(t.last().lineReceipts).toEqual({})
    // An outside change lands between applying the write and reading the file for the page.
    t.actions.values = () => {
      t.actions.values = undefined
      writeFileSync(t.path, JSON.stringify({ [key]: { back: '外部' } }))
    }
    await edit(2, '甲', '乙')
    expect(t.last().lineAck).toBe(2)
    expect(t.last().lineReceipts).toEqual({})
    expect(t.last().desktop.lines.find(row => row.key === 'back')?.text).toBe('外部')
  })

  it.each(['closed', 'reopened', 'external'])('finishes submitted line edits in their original window queue (%s)', async (mode) => {
    const key = 'desktop.lineOverrides'
    const t = await setup({ text: JSON.stringify({ [key]: { back: '原句', event: '别句' } }) })
    t.settings.setFile(t.path)
    t.settings.open()
    await t.settings.idle()
    t.states.length = 0
    const edit = (lineEdit: number, previous: string, back: string, afterLineEdit?: number) =>
      t.settings.onPage({ type: 'set', key, line: 'back', lineEdit, previous, afterLineEdit, value: { back } })
    let release!: () => void
    const held = new Promise<void>((resolve) => { release = resolve })
    // Occupy the same queue as a running sync without timing filesystem operations.
    void t.settings['exclusive'](() => held)
    await edit(1, '原句', '改写')
    if (mode === 'external') {
      void t.settings['exclusive'](() => writeFile(t.path, JSON.stringify({ [key]: { back: '外部', event: '同步' } })))
    }
    await edit(2, '改写', '-', 1)
    await t.settings.onPage({ type: 'close' })
    if (mode !== 'closed') {
      t.settings.open()
      t.settings.redraw()
    }
    release()
    await t.settings.idle()
    const external = mode === 'external'
    const expected = external ? { back: '外部', event: '同步' } : { back: '-', event: '别句' }
    expect((await t.written())[key]).toEqual(expected)
    if (mode === 'closed') {
      expect(t.states).toEqual([])
      return
    }
    expect(t.states.length).toBeGreaterThan(0)
    for (const state of t.states) {
      expect(state.lineAck).toBe(0)
      expect(state.errors[key]).toBeUndefined()
    }
    // The new window starts at one and cannot depend on a previous window's two.
    await edit(1, expected.back, '旧编号', 2)
    await t.settings.idle()
    expect((await t.written())[key]).toEqual(expected)
    await edit(2, expected.back, '新句')
    await edit(3, '新句', '再改', 2)
    await t.settings.idle()
    expect((await t.written())[key]).toEqual({ ...expected, back: '再改' })
    expect(t.last().errors[key]).toBeUndefined()
    expect(t.last().lineAck).toBe(3)
  })

  it('opens the log directory without passing any settings to the command', async () => {
    const t = await setup()
    await t.page({ type: 'open', what: 'logs' })
    expect(t.runs.at(-1)).toMatchObject({ file: '/usr/bin/open', args: [t.deps.logsDir] })
  })

  it('has nothing to do until it knows where the file is', async () => {
    const t = await setup()
    expect(t.settings.taken()).toEqual([])
    expect(t.settings.open()).toBe(false)
    expect(t.settings.change({ 'desktop.tea': false })).toBe(false)
  })

  it('takes only a file that is named settings.json', async () => {
    const t = await setup()
    for (const path of ['settings.json', '/home/user/other.json', `/home/user/${'x'.repeat(2000)}/settings.json`])
      expect(t.settings.setFile(path)).toBe(false)
    expect(validSettingsPath('/home/user/settings.json', '/etc/old.json')).toBe(false)
    expect(t.settings.setFile(t.path)).toBe(true)
    expect(t.settings.taken()).toEqual(['settings'])
  })

  it('keeps the place of the file, so it works on the next start without Hammerspoon', async () => {
    const t = await setup({ text: '{"desktop.sitMinutes": 90}' })
    t.settings.setFile(t.path)
    await t.settings.idle()
    const again = await t.make()
    expect(again.taken()).toEqual(['settings'])
    expect(t.calls.desk.at(-1)).toEqual({ sitMinutes: 90 })
  })

  it('writes a key of Hammerspoon that the schema does not have, and does not take a value that does not fit', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    expect(t.settings.change({ 'example.plugin': 'on', 'desktop.tea': false })).toBe(true)
    await t.settings.idle()
    expect(await t.written()).toMatchObject({ 'example.plugin': 'on', 'desktop.tea': false })
    const before = await readFile(t.path, 'utf8')
    // Not taken, so Hammerspoon writes it itself.
    expect(t.settings.change({ 'desktop.meal': false, 'desktop.perHour': 31 })).toBe(false)
    await t.settings.idle()
    expect(await readFile(t.path, 'utf8')).toBe(before)
  })

  it('writes a change of the window, gives it to the watchers and the voice, and draws again', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    expect(t.settings.open()).toBe(true)
    await t.page({ type: 'set', key: 'desktop.sitMinutes', value: 90 })
    expect((await t.written())['desktop.sitMinutes']).toBe(90)
    expect(t.calls.desk.at(-1)).toEqual({ sitMinutes: 90 })
    await t.page({ type: 'set', key: 'voice.engine', value: 'sovits' })
    expect(t.calls.voice.at(-1)).toEqual({ engine: 'sovits', vary: true, timeoutS: 8 })
    expect(t.last().pages.flatMap(page => page.groups.flatMap(group => group.items)).find(item => item.key === 'voice.engine')?.value).toBe('sovits')
  })

  it('shows why a value is refused, and writes nothing', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    t.settings.open()
    await t.page({ type: 'set', key: 'desktop.sitMinutes', value: 9999 })
    expect(t.last().errors['desktop.sitMinutes']).toContain('之间')
    expect(await t.written()).toEqual({})
  })

  it('writes what Hammerspoon changed, and keeps the other keys', async () => {
    const t = await setup({ text: '{"desktop.tea": false}' })
    t.settings.setFile(t.path)
    expect(t.settings.change({ 'desktop.meal': false }, ['desktop.tea'])).toBe(true)
    await t.settings.idle()
    expect(await t.written()).toEqual({ 'description': expect.any(String), 'desktop.meal': false })
  })

  it('takes a change that another writer makes in the file', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    await t.settings.idle()
    await writeFile(t.path, '{"desktop.net": false}')
    await vi.waitFor(() => expect(t.calls.desk.at(-1)).toEqual({ net: false }), { timeout: 5000 })
  })

  it('changes her size, voice switch, and whether she is shown, and tells Hammerspoon', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    t.settings.open()
    await t.page({ type: 'natsume', key: 'natsume.scale', value: 1.5 })
    await t.page({ type: 'natsume', key: 'natsume.muted', value: true })
    await t.page({ type: 'natsume', key: 'natsume.hidden', value: true })
    expect(t.local).toEqual({ scale: 1.5, muted: true, hidden: true })
    expect(t.calls.published.at(-1)).toEqual({ event: 'local', scale: 1.5, muted: true, hidden: true })
    // Hidden stays hidden on the next start.
    t.local.hidden = false
    await t.make()
    expect(t.local.hidden).toBe(true)
  })

  it('keeps whether she is shown over a restart, and tells a new subscriber', async () => {
    const t = await setup()
    // She was hidden before the file was known.
    t.local.hidden = true
    t.settings.setFile(t.path)
    await t.settings.idle()
    t.local.hidden = false
    const again = await t.make()
    expect(t.local.hidden).toBe(true)
    again.tellLocal()
    expect(t.calls.published.at(-1)).toEqual({ event: 'local', scale: 1, muted: false, hidden: true })
    // Shown again while the sender is away: the next start does not hide her.
    t.local.hidden = false
    again.localChanged()
    await again.idle()
    const third = await t.make()
    expect(t.local.hidden).toBe(false)
    third.tellLocal()
    expect(t.calls.published.at(-1)).toEqual({ event: 'local', scale: 1, muted: false, hidden: false })
  })

  it('does not tell a voice switch that nothing here knows, so the sender keeps its own', async () => {
    const t = await setup()
    t.actions.local = () => ({ scale: 1, hidden: false })
    t.settings.setFile(t.path)
    await t.settings.idle()
    t.settings.tellLocal()
    expect(t.calls.published.at(-1)).toEqual({ event: 'local', scale: 1, hidden: false })
  })

  it('stores a key from the dialog without putting it on a command line, on the page, or in the log', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    t.settings.open()
    await t.page({ type: 'promptKey', name: 'fish' })
    expect(t.last().keys.fish).toMatchObject({ stored: true, note: '存好了' })
    await t.page({ type: 'testKey', name: 'fish' })
    expect(t.last().keys.fish?.test).toBe('ok')
    expect(JSON.stringify(t.runs.map(run => run.args))).not.toContain(KEY)
    expect(JSON.stringify(t.states)).not.toContain(KEY)
    expect(t.logger.text).not.toContain(KEY)
    expect(t.calls.published).toContainEqual({ event: 'keys' })
    await t.page({ type: 'promptKey', name: 'test' })
    expect(t.runs.filter(run => run.file.endsWith('osascript'))).toHaveLength(1)
  })

  it('empties the kept lines, adds an application, and asks for the old panel', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    t.settings.open()
    await t.page({ type: 'clearCache' })
    expect(t.last().voice.cache).toBe('0 KB · 0 句')
    await t.page({ type: 'pickApp' })
    expect((await t.written())['desktop.appModes']).toMatchObject({ 'com.example.app': 'quiet', 'com.apple.Terminal': 'quiet' })
    await t.page({ type: 'hsPanel' })
    expect(t.calls.published).toContainEqual({ event: 'panel' })
  })

  it('logs no value of a setting and no path', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    t.settings.open()
    await t.page({ type: 'set', key: 'desktop.bedtime', value: 'MARKER-reply' })
    t.settings.change({ 'no.such': 'MARKER-value' })
    await t.settings.idle()
    expect(t.logger.text).not.toContain('MARKER')
    expect(t.logger.text).not.toContain(t.folder)
  })

  it('leaves nothing behind when the window is closed', async () => {
    const t = await setup()
    t.settings.setFile(t.path)
    t.settings.open()
    await t.page({ type: 'close' })
    const drawn = t.states.length
    t.settings.change({ 'desktop.tea': false })
    await t.settings.idle()
    expect(t.states).toHaveLength(drawn)
  })

  it('takes the settings of the shared preferences when nobody says a place, and only then', async () => {
    const t = await setup({ text: '{"desktop.sitMinutes": 90}' })
    t.deps.prefsDir = join(t.folder, 'none')
    await t.make()
    expect(t.logger.text).toContain('settings-no-file')
    t.deps.prefsDir = t.folder
    const taken = await t.make()
    expect(taken.taken()).toEqual(['settings'])
    expect(t.calls.desk.at(-1)).toEqual({ sitMinutes: 90 })
    // A place that is said later is the one that counts.
    const other = join(t.folder, 'elsewhere', 'settings.json')
    expect(taken.setFile(other)).toBe(true)
    await taken.idle()
    const again = await t.make()
    expect(again.taken()).toEqual(['settings'])
    expect(JSON.parse(await readFile(t.deps.statePath, 'utf8')).file.path).toBe(other)
  })

  it('tells the window why a folder that is not a checkout is not synced, without running git', async () => {
    const t = await setup()
    const git = vi.fn()
    t.deps.sync = { git: () => git, clock: new FakeClock() }
    const settings = await t.make()
    settings.setFile(t.path)
    settings.open()
    await t.handlers()!.message({ type: 'ready' })
    await vi.waitFor(() => expect(t.last().sync?.note).toContain('没开'))
    expect(t.last().sync?.on).toBe(false)
    expect(git).not.toHaveBeenCalled()
  })

  it('does not run git for a checkout while the sync is switched off', async () => {
    const t = await setup()
    await mkdir(join(t.folder, '.git'))
    const git = vi.fn()
    const clock = new FakeClock()
    t.deps.sync = { git: () => git, clock, off: true }
    const settings = await t.make()
    settings.setFile(t.path)
    settings.open()
    await t.handlers()!.message({ type: 'ready' })
    await settings.onPage({ type: 'syncNow' })
    await settings.onPage({ type: 'syncChoose', id: 'x', choice: 'mine' })
    await settings.idle()
    clock.advance(24 * 3_600_000)
    expect(git).not.toHaveBeenCalled()
    expect(t.last().sync).toMatchObject({ on: false, note: expect.stringContaining('NATSUME_NO_SETTINGS_SYNC') })
  })
})

it('shows the beat in Appearance and checks only on request', async () => {
  const t = await setup()
  const check = vi.fn()
  t.actions.beatStatus = () => '正在找拍'
  t.actions.checkBeats = check
  t.settings.setFile(t.path)
  t.settings.open()
  await t.page({ type: 'ready' })
  expect(check).not.toHaveBeenCalled()
  expect(t.last().natsume.beatStatus).toBe('正在找拍')
  expect(t.last().pages.find(p => p.id === 'look')?.groups.flatMap(g => g.entries)).toContainEqual(expect.objectContaining({ block: 'natsume.beats' }))
  await t.page({ type: 'checkBeats' })
  expect(check).toHaveBeenCalledOnce()
})

it('keeps beat updates out of the draw queue and samples current state on reopen', async () => {
  const t = await setup()
  let status = '等待音乐'
  t.actions.beatStatus = () => status
  t.settings.setFile(t.path)
  await t.settings.idle()
  t.settings.open()
  await t.page({ type: 'ready' })
  expect(t.last().natsume.beatStatus).toBe(status)
  const loads = t.states.length
  status = '正在找拍'
  t.settings.updateBeatStatus()
  await t.settings.idle()
  expect(t.states).toHaveLength(loads)
  expect(t.window.beats).toEqual([status])
  t.settings.redraw()
  status = '已跟拍'
  t.settings.updateBeatStatus()
  await t.settings.idle()
  expect(t.last().natsume.beatStatus).toBe(status)
  await t.page({ type: 'close' })
  status = '已关闭'
  t.settings.updateBeatStatus()
  expect(t.window.beats).toEqual(['正在找拍', '已跟拍'])
  t.settings.open()
  await t.page({ type: 'ready' })
  expect(t.last().natsume.beatStatus).toBe(status)
})

it('can save the first choice in an empty preferences folder and restore it', async () => {
  const t = await setup()
  await rm(t.path)
  t.deps.prefsDir = t.folder
  const seen: unknown[] = []
  t.actions.values = values => seen.push(values)
  const settings = await t.make()
  expect(seen.at(-1)).toEqual({})
  await settings.onPage({ type: 'set', key: 'motion.followBeat', value: false })
  await settings.onPage({ type: 'set', key: 'motion.activity', value: 'lively' })
  await settings.idle()
  settings.stop()
  await t.make()
  expect(seen.at(-1)).toMatchObject({ 'motion.followBeat': false, 'motion.activity': 'lively' })
})

it('watches a late legacy file in an empty folder, restores it and prefers the current name', async () => {
  const t = await setup()
  await rm(t.path)
  t.deps.prefsDir = t.folder
  const seen: unknown[] = []
  t.actions.values = values => seen.push(values)
  const first = await t.make()
  const old = join(t.folder, LEGACY_NAMES['settings.json']!)
  const saved = { 'motion.followBeat': false, 'roam.enabled': true }
  await writeFile(old, JSON.stringify(saved))
  await vi.waitFor(() => expect(seen.at(-1)).toEqual(saved), { timeout: 3000 })
  first.stop()
  // A previous version may have kept the primary path alone.
  await writeFile(t.deps.statePath, JSON.stringify({ file: { path: t.path } }))
  seen.length = 0
  const next = await t.make()
  expect(seen.at(-1)).toEqual(saved)
  next.change({ 'desktop.tea': false })
  await next.idle()
  expect(await t.written()).toMatchObject({ ...saved, 'desktop.tea': false })
  await writeFile(old, '{}')
  next.senderGone()
  await next.idle()
  expect(seen.at(-1)).toMatchObject(saved)
})

it('does not infer legacy settings for an unrelated handoff folder', async () => {
  const t = await setup()
  t.deps.prefsDir = join(t.folder, 'shared')
  const other = join(t.folder, 'other')
  await mkdir(other)
  await writeFile(join(other, LEGACY_NAMES['settings.json']!), '{"motion.activity":"quiet"}')
  const seen: unknown[] = []
  t.actions.values = values => seen.push(values)
  t.settings.setFile(join(other, 'settings.json'))
  await t.settings.idle()
  expect(seen).toEqual([{}])
})

it('follows atomic replacements, recreation and a new directory at the same path on disk', async () => {
  const t = await setup()
  const folder = join(t.folder, 'prefs')
  const path = join(folder, 'settings.json')
  const old = join(folder, LEGACY_NAMES['settings.json']!)
  const off = '{"motion.followBeat":false}'
  const seen: unknown[] = []
  t.actions.values = all => seen.push(all['motion.followBeat'])
  await mkdir(folder)
  await writeFile(old, off)
  t.settings.setFile(path, old)
  await t.settings.idle()
  expect(seen).toEqual([false])

  const replace = async (text: string) => {
    const next = join(t.folder, 'next')
    await writeFile(next, text)
    await rename(next, path)
  }
  await replace('{"motion.followBeat":true}')
  await vi.waitFor(() => expect(seen.at(-1)).toBe(true), { timeout: 3000 })
  await replace(off)
  await vi.waitFor(() => expect(seen.at(-1)).toBe(false), { timeout: 3000 })
  await rm(old)
  await rm(path)
  t.settings.senderGone()
  await t.settings.idle()
  expect(seen).not.toContain(undefined)
  await writeFile(path, '{"motion.followBeat":true}')
  await vi.waitFor(() => expect(seen.at(-1)).toBe(true), { timeout: 3000 })

  await rename(folder, join(t.folder, 'away'))
  await mkdir(folder)
  await writeFile(path, off)
  // Some systems do not signal that the watched folder itself moved.
  t.settings.setFile(path, old)
  await t.settings.idle()
  expect(seen.at(-1)).toBe(false)
  await replace('{"motion.followBeat":true}')
  await vi.waitFor(() => expect(seen.at(-1)).toBe(true), { timeout: 3000 })
  expect(await readFile(path, 'utf8')).toBe('{"motion.followBeat":true}')
})

describe('the preview on the window of the settings (PRO-1633)', () => {
  async function withPreview() {
    const t = await setup()
    const calls: unknown[][] = []
    t.actions.preview = {
      play: (id, choice) => calls.push(['play', id, choice]),
      stop: () => calls.push(['stop']),
      loop: on => calls.push(['loop', on]),
      status: () => ({}),
    }
    t.settings.setFile(t.path)
    t.settings.open()
    await t.page({ type: 'ready' })
    return { ...t, calls }
  }

  it('lists what can be played, and passes on a play with the switches', async () => {
    const t = await withPreview()
    const preview = t.last().preview!
    expect(preview).toMatchObject({ speed: 1, loop: false, status: {} })
    expect(preview.list.groups.map(group => group.name)).toEqual(['表情', '手势', '动作', '小场景', '听歌的动法'])
    expect(preview.list.total).toBe(preview.list.groups.flatMap(group => group.clips).length)
    await t.page({ type: 'preview', act: 'play', name: 'action.nod' })
    await t.page({ type: 'preview', act: 'stop' })
    expect(t.calls).toEqual([['play', 'action.nod', { speed: 1, loop: false }], ['stop']])
  })

  it('keeps the speed and the loop on this Mac, not with the settings', async () => {
    const t = await withPreview()
    await t.page({ type: 'preview', act: 'speed', v: 0.25 })
    await t.page({ type: 'preview', act: 'loop', v: true })
    await t.page({ type: 'preview', act: 'speed', v: 3 })
    expect(t.last().preview).toMatchObject({ speed: 0.25, loop: true })
    expect(await t.written()).toEqual({})
    expect(JSON.parse(await readFile(t.deps.statePath, 'utf8'))).toMatchObject({ preview: { speed: 0.25, loop: true } })
    const again = await t.make()
    again.open()
    await again.onPage({ type: 'preview', act: 'play', name: 'face.smile' })
    expect(t.calls.at(-1)).toEqual(['play', 'face.smile', { speed: 0.25, loop: true }])
  })

  it('stops when the window goes, also with no message of the page', async () => {
    const t = await withPreview()
    t.handlers()!.closed()
    expect(t.calls).toEqual([['stop']])
    // A message that was on its way plays nothing.
    await t.page({ type: 'preview', act: 'play', name: 'action.nod' })
    expect(t.calls).toEqual([['stop']])
  })

  it('stops when the extension stops', async () => {
    const t = await withPreview()
    t.settings.stop()
    expect(t.calls[0]).toEqual(['stop'])
  })
})

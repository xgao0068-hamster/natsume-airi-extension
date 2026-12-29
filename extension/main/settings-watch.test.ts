import type { PanelState } from '../settings/panel'
import type { SettingsDeps } from './settings'

import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, expect, it, vi } from 'vitest'

import { motionChoice } from '../settings/apply'
import { LEGACY_NAMES } from '../sync/merge'
import { Settings } from './settings'
import { MemoryLogger } from './test-support'

const watch = vi.hoisted(() => vi.fn())
vi.mock('node:fs', async original => ({ ...await original<typeof import('node:fs')>(), watch }))

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return { ...fs, readFile: vi.fn(fs.readFile) }
})

const off = '{"motion.followBeat":false}'
const cleanup: Settings[] = []
let root: string
afterEach(async () => {
  for (const settings of cleanup.splice(0))
    settings.stop()
  vi.useRealTimers()
  watch.mockReset()
  vi.mocked(readFile).mockReset()
  await rm(root, { recursive: true, force: true })
})

async function setup() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  root = await mkdtemp(join(tmpdir(), 'settings-watch-'))
  const folder = join(root, 'prefs')
  await mkdir(folder)
  const path = join(folder, 'settings.json')
  await writeFile(path, '{}')
  const watchers: Array<EventEmitter & { close: ReturnType<typeof vi.fn> }> = []
  watch.mockImplementation((_folder, changed) => {
    const watcher = Object.assign(new EventEmitter(), { close: vi.fn() })
    watcher.on('change', changed)
    watchers.push(watcher)
    return watcher
  })
  const applied: boolean[] = []
  const panels: PanelState[] = []
  const menu = vi.fn()
  const listen = vi.fn()
  const check = vi.fn()
  const onApply = vi.fn()
  const shown: unknown[] = []
  const running: boolean[] = []
  const deps: SettingsDeps = {
    movedPath: join(root, 'moved'), statePath: join(root, 'state.json'),
    cacheDir: join(root, 'cache'), logsDir: join(root, 'logs'), prefsDir: folder,
    checkAssets: async () => true, pickApp: async () => undefined,
    run: async () => ({ code: 44, stdout: '' }), get: async () => 200,
    createWindow: handlers => ({
      focus: vi.fn(), close: handlers.closed, beatStatus: vi.fn(),
      push: (state) => {
        panels.push(state)
        shown.push(state.pages.flatMap(p => p.groups.flatMap(g => g.items))
          .find(item => item.key === 'motion.followBeat')?.value)
        running.push(applied.at(-1)!)
      },
    }),
  }
  const logger = new MemoryLogger()
  const make = () => new Settings(deps, {
    values: (all) => {
      applied.push(motionChoice(all).followBeat)
      onApply()
    },
    menuFile: menu, listen, checkBeats: check,
    desk: vi.fn(), voice: vi.fn(), size: vi.fn(), hidden: vi.fn(), muted: vi.fn(),
    local: () => ({ scale: 1, hidden: false }), listening: () => false, publish: () => false,
  }, logger)
  const settings = make()
  cleanup.push(settings)
  const advance = async (ms: number) => {
    vi.advanceTimersByTime(ms)
    await settings.idle()
  }
  const open = async () => {
    settings.open()
    await settings.onPage({ type: 'ready' })
    await settings.idle()
  }
  return { panels, menu, listen, check, onApply, path, folder, watchers, settings, applied, shown, running, open, advance, logger, make }
}

function denied(): never {
  throw Object.assign(new Error('private detail'), { code: 'EACCES' })
}

it.each(['registration', 'error', 'missed event'])('applies an external opt-out before showing it on reopen after %s', async (fault) => {
  const t = await setup()
  if (fault === 'registration')
    watch.mockImplementationOnce(denied)
  await t.settings.start()
  await t.open()
  expect(t.shown.at(-1)).toBe(true)
  expect(t.applied).toEqual([true])
  await t.settings.onPage({ type: 'close' })
  if (fault === 'error') {
    t.watchers[0]!.emit('error', new Error('private detail'))
    expect(t.watchers[0]!.close).toHaveBeenCalledOnce()
  }
  await writeFile(t.path, off)
  expect(t.applied).toEqual([true])
  await t.open()
  expect(t.shown.at(-1)).toBe(false)
  expect(t.running).toEqual(t.shown)
  expect(t.applied).toEqual([true, false])
  expect(t.logger.text).not.toContain('private detail')
  expect(t.logger.text).not.toContain(root)
  expect(await readFile(t.path, 'utf8')).toBe(off)
  await t.advance(60_000)
  expect(watch).toHaveBeenCalledTimes(fault === 'missed event' ? 1 : 2)
  expect(t.applied).toEqual([true, false])
})

it('recovers without a window and coalesces changes to the old and current names', async () => {
  const t = await setup()
  // The legacy name is eligible only until a primary file has been seen.
  await rm(t.path)
  await t.settings.start()
  t.watchers[0]!.emit('error', new Error())
  await writeFile(join(t.folder, LEGACY_NAMES['settings.json']!), off)
  await t.advance(1000)
  expect(t.applied).toEqual([true, false])
  expect(t.watchers).toHaveLength(2)
  await writeFile(join(root, 'next'), '{}')
  await rename(join(root, 'next'), t.path)
  for (const name of [LEGACY_NAMES['settings.json'], 'settings.json', null])
    t.watchers[1]!.emit('change', 'rename', name)
  await t.advance(99)
  expect(t.applied).toEqual([true, false])
  await t.advance(1)
  expect(t.applied).toEqual([true, false, true])
})

it('bounds failed registrations, then accepts a repeated handoff without duplicate watches', async () => {
  const t = await setup()
  for (let i = 0; i < 5; i++)
    watch.mockImplementationOnce(denied)
  await t.settings.start()
  for (const delay of [1000, 2000, 4000, 8000]) {
    const before = watch.mock.calls.length
    await t.advance(delay - 1)
    expect(watch).toHaveBeenCalledTimes(before)
    await t.advance(1)
    expect(watch).toHaveBeenCalledTimes(before + 1)
  }
  expect(vi.getTimerCount()).toBe(0)
  expect(t.logger.text).toContain('paused')
  await writeFile(t.path, off)
  await t.advance(120_000)
  expect(t.applied).toEqual([true])
  t.settings.setFile(t.path)
  t.settings.setFile(t.path)
  await t.settings.idle()
  expect(t.applied).toEqual([true, false])
  expect(t.watchers).toHaveLength(1)
  const reads = vi.mocked(readFile).mock.calls.length
  await t.advance(120_000)
  expect(readFile).toHaveBeenCalledTimes(reads)
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps a saved opt-out through invalid JSON, a missing file, and a read error', async () => {
  const t = await setup()
  await writeFile(t.path, off)
  await t.settings.start()
  await t.open()
  await writeFile(t.path, '{')
  t.watchers[0]!.emit('error', new Error())
  await t.advance(1000)
  expect(await readFile(t.path, 'utf8')).toBe('{')
  await rm(t.path)
  t.watchers[1]!.emit('change', 'rename', 'settings.json')
  await t.advance(100)
  await expect(readFile(t.path)).rejects.toMatchObject({ code: 'ENOENT' })
  await writeFile(t.path, '{}')
  vi.mocked(readFile).mockRejectedValueOnce(Object.assign(new Error('private detail'), { code: 'EIO' }))
  t.settings.redraw()
  await t.settings.idle()
  expect(t.applied).toEqual([false])
  expect(t.shown.every(value => value === false)).toBe(true)
  expect(t.logger.text).not.toContain('private detail')
  t.settings.redraw()
  await t.settings.idle()
  expect(t.applied).toEqual([false, true])
  expect(t.shown.at(-1)).toBe(true)
  expect(t.watchers).toHaveLength(2)
})

it('waits for the directory to return without creating it or applying defaults', async () => {
  const t = await setup()
  await writeFile(t.path, off)
  await t.settings.start()
  await rename(t.folder, join(root, 'away'))
  t.watchers[0]!.emit('change', 'rename', 'prefs')
  await t.advance(100)
  await t.advance(1000)
  await expect(mkdir(t.folder)).resolves.toBeUndefined()
  await t.advance(2000)
  expect(t.watchers).toHaveLength(2)
  expect(t.applied).toEqual([false])
  await writeFile(t.path, '{}')
  t.watchers[1]!.emit('change', 'rename', 'settings.json')
  await t.advance(100)
  expect(t.applied).toEqual([false, true])
})

it('replaces a silent watch on the old inode and ignores its late callbacks', async () => {
  const t = await setup()
  await t.settings.start()
  await rename(t.folder, join(root, 'away'))
  await mkdir(t.folder)
  await writeFile(t.path, off)
  await t.open()
  expect(t.applied).toEqual([true, false])
  expect(t.watchers).toHaveLength(2)
  const [old, current] = t.watchers
  expect(old!.close).toHaveBeenCalledOnce()
  old!.emit('error', new Error())
  old!.emit('close')
  old!.emit('change', 'rename', null)
  expect(current!.close).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
  await t.settings.onPage({ type: 'close' })
  current!.emit('change', 'rename', null)
  t.settings.stop()
  expect(vi.getTimerCount()).toBe(0)
  expect(current!.close).toHaveBeenCalledOnce()
})

it.each(['stop', 'switch', 'newer event'])('discards an in-flight page snapshot on %s', async (mode) => {
  const t = await setup()
  await writeFile(t.path, off)
  await t.settings.start()
  await t.open()
  let release!: (value: string) => void
  const held = new Promise<string>((resolve) => { release = resolve })
  let reading!: () => void
  const started = new Promise<void>((resolve) => { reading = resolve })
  vi.mocked(readFile).mockImplementationOnce(() => {
    reading()
    return held
  })
  t.settings.redraw()
  await started
  if (mode === 'newer event')
    t.watchers[0]!.emit('change', 'change', 'settings.json')
  else
    t.watchers[0]!.emit('error', new Error())
  if (mode === 'stop') {
    t.settings.stop()
  }
  else if (mode === 'switch') {
    const other = join(root, 'settings.json')
    await writeFile(other, off)
    t.settings.setFile(other)
  }
  release('{}')
  await t.settings.idle()
  await t.advance(100)
  expect(t.applied).toEqual(mode === 'switch' ? [false, false] : [false])
  expect(t.shown.every(value => value === false)).toBe(true)
  expect(vi.getTimerCount()).toBe(0)
  expect(t.watchers).toHaveLength(mode === 'switch' ? 2 : 1)
  t.settings.stop()
  const next = t.make()
  cleanup.push(next)
  await next.start()
  expect(t.applied.at(-1)).toBe(false)
  expect(t.watchers.filter(w => !w.close.mock.calls.length)).toHaveLength(1)
})

it('does not retry forever when each new watch immediately closes', async () => {
  const t = await setup()
  await t.settings.start()
  for (const delay of [1000, 2000, 4000, 8000]) {
    t.watchers.at(-1)!.emit('close')
    await t.advance(delay)
  }
  t.watchers.at(-1)!.emit('error', new Error())
  expect(t.watchers).toHaveLength(5)
  expect(vi.getTimerCount()).toBe(0)
  await writeFile(t.path, off)
  await t.open()
  expect(t.watchers).toHaveLength(6)
  expect(t.applied).toEqual([true, false])
  expect(t.running).toEqual(t.shown)
})

it('retrieves a valid snapshot after a transient read failure without replacing the watch', async () => {
  const t = await setup()
  await t.settings.start()
  await writeFile(t.path, '{')
  t.watchers[0]!.emit('change', 'change', 'settings.json')
  await t.advance(100)
  await writeFile(t.path, off)
  await t.advance(1000)
  expect(t.applied).toEqual([true, false])
  expect(t.watchers).toHaveLength(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('refreshes the wheel on ready without reapplying unchanged preferences', async () => {
  const t = await setup()
  await t.settings.start()
  await writeFile(join(t.folder, 'context-menu.json'), '["tea"]')
  await t.open()
  expect(t.menu).toHaveBeenLastCalledWith('["tea"]')
  t.settings.redraw()
  t.settings.redraw()
  await t.settings.idle()
  expect(t.listen).toHaveBeenCalledOnce()
  expect(t.applied).toEqual([true])
})

for (const via of ['panel', 'menu', 'sender']) {
  it.each(['missing', 'away', 'replacement', 'legacy on', 'legacy empty', 'invalid'])(
    `protects the current file and shows the last opt-out on a ${via} edit during %s`, async (gap) => {
      const t = await setup()
      await writeFile(t.path, off)
      await t.settings.start()
      await t.open()
      await t.settings.onPage({ type: 'close' })
      t.shown.length = 0
      const old = join(t.folder, LEGACY_NAMES['settings.json']!)
      const legacy = gap === 'legacy on' ? '{"motion.followBeat":true}' : '{}'
      if (gap === 'away' || gap === 'replacement') {
        await rename(t.folder, join(root, 'away'))
        if (gap === 'replacement')
          await mkdir(t.folder)
      }
      else {
        await rm(t.path)
        if (gap.startsWith('legacy'))
          await writeFile(old, legacy)
        if (gap === 'invalid')
          await writeFile(t.path, '{')
      }
      await t.open()
      expect.soft(t.shown.at(-1)).toBe(false)
      const key = 'desktop.tea'
      if (via === 'sender')
        expect(t.settings.change({ [key]: false })).toBe(true)
      else if (via === 'menu')
        t.settings.choose(key, false)
      else
        await t.settings.onPage({ type: 'set', key, value: false })
      await t.settings.idle()
      await t.settings.onPage({ type: 'checkBeats' })
      expect.soft(t.applied).toEqual([false])
      expect.soft(t.check).not.toHaveBeenCalled()
      expect.soft(t.shown.every(value => value === false)).toBe(true)
      if (via === 'sender')
        expect.soft(t.logger.text).toContain('settings-refused')
      else
        expect.soft(t.panels.at(-1)?.errors[key]).toBeTruthy()
      if (gap.startsWith('legacy'))
        expect(await readFile(old, 'utf8')).toBe(legacy)
      if (gap === 'invalid')
        expect(await readFile(t.path, 'utf8')).toBe('{')
      else
        await expect(readFile(t.path)).rejects.toMatchObject({ code: 'ENOENT' })
      if (gap === 'away')
        await mkdir(t.folder)
      await writeFile(t.path, '{}')
      t.settings.redraw()
      await t.settings.idle()
      expect(t.applied.at(-1)).toBe(true)
      expect(t.shown.at(-1)).toBe(true)
      t.settings.choose(key, false)
      await t.settings.idle()
      expect(JSON.parse(await readFile(t.path, 'utf8'))[key]).toBe(false)
      expect(t.panels.at(-1)?.errors[key]).toBeUndefined()
    })
}

it('does not offer defaults or start checking beats before a first trustworthy snapshot', async () => {
  const t = await setup()
  await writeFile(t.path, '{')
  await t.settings.start()
  await t.open()
  await t.settings.onPage({ type: 'checkBeats' })
  expect(t.applied).toEqual([])
  expect(t.shown).toEqual([])
  expect(t.check).not.toHaveBeenCalled()
})

it.each(['success', 'external'])('acknowledges A and B across two invalidated reads and a queued refresh (%s)', async (mode) => {
  const t = await setup()
  const key = 'desktop.lineOverrides'
  const line = 'greet.hello'
  const text = (value: string) => JSON.stringify({ [key]: { [line]: value } })
  await writeFile(t.path, text('原句'))
  await t.settings.start()
  await t.open()
  t.panels.length = 0
  t.onApply.mockImplementationOnce(() => {
    for (let pass = 0; pass < 2; pass++) {
      vi.mocked(readFile).mockImplementationOnce(async () => {
        t.watchers[0]!.emit('change', 'rename', 'settings.json')
        if (pass === 1 && mode === 'external')
          await writeFile(t.path, text('外部'))
        return text('甲')
      })
    }
  })
  const edit = (lineEdit: number, previous: string, value: string) =>
    t.settings.onPage({ type: 'set', key, line, previous, value: { [line]: value }, lineEdit, afterLineEdit: lineEdit === 2 ? 1 : undefined })
  await edit(1, '原句', '甲')
  t.settings.redraw()
  await edit(2, '甲', '乙')
  await t.settings.idle()
  const first = t.panels.find(panel => panel.lineAck === 1)!
  expect(first.desktop.lines.find(row => row.key === line)?.text).toBe(mode === 'success' ? '甲' : '外部')
  expect(first.lineReceipts).toEqual(mode === 'success' ? { [line]: 1 } : {})
  const last = t.panels.at(-1)!
  expect(last.lineAck).toBe(2)
  expect(last.lineReceipts).toEqual(mode === 'success' ? { [line]: 2 } : {})
  expect(Boolean(last.errors[key])).toBe(mode === 'external')
  expect(JSON.parse(await readFile(t.path, 'utf8'))[key][line]).toBe(mode === 'success' ? '乙' : '外部')
})

it.each(['second line', 'missing file'])('keeps unverified line edits across a second change (%s)', async (mode) => {
  const t = await setup()
  const key = 'desktop.lineOverrides'
  const first = 'greet.hello'
  const second = 'greet.noEvent'
  const moved = join(root, 'moved.json')
  await writeFile(t.path, JSON.stringify({ 'motion.followBeat': false, [key]: { [first]: 'one', [second]: 'two' } }))
  await t.settings.start()
  await t.open()
  t.panels.length = 0
  t.onApply.mockImplementationOnce(() => {
    for (let pass = 0; pass < 2; pass++) {
      vi.mocked(readFile).mockImplementationOnce(async () => {
        t.watchers[0]!.emit('change', 'rename', 'settings.json')
        if (pass === 1 && mode === 'missing file')
          await rename(t.path, moved)
        return off
      })
    }
  })
  await t.settings.onPage({ type: 'set', key, line: first, previous: 'one', lineEdit: 1, value: { [first]: 'alpha' } })
  if (mode === 'second line') {
    await t.settings.onPage({ type: 'set', key, line: second, previous: 'two', lineEdit: 2, value: { [second]: 'beta' } })
    await t.settings.idle()
    expect(JSON.parse(await readFile(t.path, 'utf8'))[key]).toEqual({ [first]: 'alpha', [second]: 'beta' })
    expect(t.panels.at(-1)).toMatchObject({ lineAck: 2, lineReceipts: { [first]: 1, [second]: 2 } })
  }
  else {
    await t.settings.idle()
    expect(t.panels).toHaveLength(0)
    await t.settings.onPage({ type: 'set', key: 'motion.followBeat', value: true })
    await t.settings.idle()
    await expect(readFile(t.path)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(t.panels).toHaveLength(1)
    expect(t.panels.at(-1)?.errors['motion.followBeat']).toBeTruthy()
    expect(t.shown.at(-1)).toBe(false)
    expect(t.panels.at(-1)?.lineAck).toBeNull()
    expect(t.panels.at(-1)?.lineReceipts).toEqual({})
    await rename(moved, t.path)
    t.settings.setFile(t.path)
    await t.settings.idle()
    expect(t.panels.at(-1)).toMatchObject({ lineAck: 1, lineReceipts: { [first]: 1 } })
  }
  await t.advance(100)
  expect(t.panels.at(-1)?.lineReceipts).toEqual({})
})

it.each(['panel', 'sender'])('rechecks the file before a %s replacement if it disappears during the edit', async (via) => {
  const t = await setup()
  await writeFile(t.path, off)
  await t.settings.start()
  await t.open()
  vi.mocked(readFile).mockImplementationOnce(async () => {
    await rm(t.path)
    return off
  })
  if (via === 'sender')
    t.settings.change({ 'desktop.tea': false })
  else
    await t.settings.onPage({ type: 'set', key: 'desktop.tea', value: false })
  await t.settings.idle()
  await expect(readFile(t.path)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(t.applied).toEqual([false])
  if (via === 'sender')
    expect(t.logger.text).toContain('settings-refused')
  else
    expect(t.panels.at(-1)?.errors['desktop.tea']).toBeTruthy()
})

it('keeps the primary name after an explicit reset, then accepts a different legacy-only profile', async () => {
  const t = await setup()
  await t.settings.start()
  await rm(t.path)
  await writeFile(join(t.folder, LEGACY_NAMES['settings.json']!), off)
  await t.open()
  expect(t.applied).toEqual([true])
  expect(t.shown.at(-1)).toBe(true)
  const next = join(root, 'other')
  await mkdir(next)
  const legacy = join(next, 'old.json')
  await writeFile(legacy, off)
  t.settings.setFile(join(next, 'settings.json'), legacy)
  await t.settings.idle()
  expect(t.applied).toEqual([true, false])
  expect(t.shown.at(-1)).toBe(false)
  t.settings.change({ 'desktop.tea': false })
  await t.settings.idle()
  expect(JSON.parse(await readFile(join(next, 'settings.json'), 'utf8'))).toMatchObject({
    'motion.followBeat': false, 'desktop.tea': false,
  })
  expect(await readFile(legacy, 'utf8')).toBe(off)
})

it('does not carry a successful line predecessor to a different settings path', async () => {
  const t = await setup()
  const key = 'desktop.lineOverrides'
  const line = 'greet.hello'
  await writeFile(t.path, JSON.stringify({ [key]: { [line]: '原句' } }))
  await t.settings.start()
  await t.open()
  const edit = (lineEdit: number, previous: string, value: string, afterLineEdit?: number) =>
    t.settings.onPage({ type: 'set', key, line, previous, value: { [line]: value }, lineEdit, afterLineEdit })
  await edit(1, '原句', '甲')
  await t.settings.idle()
  expect(t.panels.at(-1)?.lineReceipts).toEqual({ [line]: 1 })
  const next = join(root, 'settings.json')
  const original = JSON.stringify({ [key]: { [line]: '甲' } })
  await writeFile(next, original)
  t.settings.setFile(next)
  await edit(2, '甲', '乙', 1)
  await t.settings.idle()
  expect(await readFile(next, 'utf8')).toBe(original)
  expect(t.panels.at(-1)?.errors[key]).toBeTruthy()
})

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
        shown.push(state.pages.flatMap(p => p.groups.flatMap(g => g.items))
          .find(item => item.key === 'motion.followBeat')?.value)
        running.push(applied.at(-1)!)
      },
    }),
  }
  const logger = new MemoryLogger()
  const make = () => new Settings(deps, {
    values: all => applied.push(motionChoice(all).followBeat),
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
  return { path, folder, watchers, settings, applied, shown, running, open, advance, logger, make }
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
  await t.settings.start()
  t.watchers[0]!.emit('error', new Error())
  await rename(t.path, join(t.folder, LEGACY_NAMES['settings.json']!))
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

import type { Feature } from './usage'

import { mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { RAYCAST_COMMANDS } from '../shared/usage'
import { FakeClock, flush } from './test-support'
import { FEATURE_NAMES, KEPT_DAYS, LINE_KINDS, listenUse, localDay, menuUse, raycastUse, SWITCH_FILE, Usage, USAGE_FILE, watchUse, WRITE_MS } from './usage'

const ALL_NAMES = [...FEATURE_NAMES, ...LINE_KINDS.flatMap(kind => ['said', 'held', 'skipped'].map(state => `line.${kind}.${state}`))]

const folders: string[] = []
afterEach(async () => {
  for (const dir of folders.splice(0))
    await rm(dir, { recursive: true, force: true })
})

/** Noon of a day, by the clock of this Mac. */
const noon = (day: number): number => new Date(2027, 0, day, 12).getTime()

async function made(over: Partial<ConstructorParameters<typeof Usage>[0]> = {}) {
  const dir = over.dir ?? await mkdtemp(join(tmpdir(), 'natsume-usage-'))
  if (!over.dir)
    folders.push(dir)
  const clock = new FakeClock()
  const time = { now: noon(2) }
  const usage = new Usage({ dir, clock, now: () => time.now, ...over })
  const file = async () => JSON.parse(await readFile(join(dir, USAGE_FILE), 'utf8')) as { v: number, era: number, days: Record<string, Record<string, number>> }
  return { dir, clock, time, usage, file }
}

/** Nothing but dates, names of the list, and numbers. */
function expectOnlyNumbers(text: string): void {
  const value = JSON.parse(text) as Record<string, unknown>
  expect(Object.keys(value)).toEqual(['v', 'era', 'days'])
  expect(typeof value.v).toBe('number')
  expect(typeof value.era).toBe('number')
  for (const [day, counts] of Object.entries(value.days as Record<string, Record<string, unknown>>)) {
    expect(day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    for (const [name, count] of Object.entries(counts)) {
      expect(ALL_NAMES).toContain(name)
      expect(Number.isInteger(count)).toBe(true)
    }
  }
}

describe('the list of names', () => {
  it.each(ALL_NAMES)('counts %s once', async (name) => {
    const t = await made()
    t.usage.count(name)
    await t.usage.flush()
    expect((await t.file()).days).toEqual({ '2027-01-02': { [name]: 1 } })
  })

  it.each(['', 'Ask', 'ask ', 'line.greet', 'line.nobody.said', 'menu.quit', '__proto__', 'constructor', 'toString', '/home/user/secret.txt', 'https://example.com', '打开备忘录'])('does not take %j', async (name) => {
    const t = await made()
    t.usage.count(name)
    t.usage.count('ask')
    await t.usage.flush()
    expect((await t.file()).days).toEqual({ '2027-01-02': { ask: 1 } })
  })

  it('has a Chinese name on the window for each, and shows the unused ones apart', async () => {
    const t = await made()
    t.usage.count('talk', 3)
    t.usage.count('ask')
    t.usage.count('line.greet.said', 2)
    t.usage.count('line.greet.skipped')
    const view = await t.usage.view()
    expect(view.used).toEqual([
      { label: '按住说话', n: 3 },
      { label: '主动说：早上打招呼', n: 2, detail: '说了 2 · 攒了 0 · 没说 1' },
      { label: '问夏目', n: 1 },
    ])
    expect(view.used.length + view.unused.length).toBe(FEATURE_NAMES.length + LINE_KINDS.length)
    expect(view.unused).toContain('唤醒')
    for (const label of view.unused)
      expect(label).toMatch(/[\u4E00-\u9FA5]/)
  })

  it('reads the events of the other processes by fixed words only', () => {
    expect(menuUse('home')).toBe('menu.home')
    expect(menuUse('quit')).toBeUndefined()
    expect(RAYCAST_COMMANDS.map(raycastUse)).toEqual(RAYCAST_COMMANDS.map(name => `raycast.${name}`))
    expect(raycastUse('ask')).toBeUndefined()
    const raycast: Feature[] = FEATURE_NAMES.filter(name => name.startsWith('raycast.'))
    expect(raycast).toHaveLength(RAYCAST_COMMANDS.length)
    expect([raycastUse('progress'), raycastUse('leaving')]).toEqual(['raycast.progress', 'raycast.leaving'])
    expect(watchUse('skip', 'botAsk', 'meeting')).toBe('line.botAsk.skipped')
    expect(watchUse('skip', 'botDone', 'apps')).toBe('line.botDone.skipped')
    expect(watchUse('ocr', undefined, 'ok')).toBe('ocr')
    expect(watchUse('study-on', undefined, 'min=25')).toBe('focus')
    expect(watchUse('study-on', undefined, 'again')).toBeUndefined()
    expect(watchUse('hold', 'greet', 'game')).toBe('line.greet.held')
    expect(watchUse('skip', 'battery', 'cap')).toBe('line.battery.skipped')
    expect(watchUse('act-skip', 'shot', 'hidden')).toBeUndefined()
    expect(watchUse('skip', 'touch', 'hidden')).toBeUndefined()
    // A line that was said is counted where it was shown.
    expect(watchUse('say', 'greet', undefined)).toBeUndefined()
    expect(listenUse('recognized', { dictation: false })).toBe('talk')
    expect(listenUse('recognized', { dictation: true })).toBe('dictation')
    // It comes only when the words went into a field: the words were counted already.
    expect(listenUse('dictated', { chars: 4 })).toBeUndefined()
    expect(listenUse('wake.hit', { n: 1 })).toBe('wake')
    expect(listenUse('heard', {})).toBeUndefined()
  })
})

describe('the names of the work in the background', () => {
  it('shows her two lines and the two commands of Raycast', async () => {
    const t = await made()
    t.usage.count('line.botAsk.said', 2)
    t.usage.count('line.botDone.skipped')
    t.usage.count('raycast.progress', 3)
    t.usage.count('raycast.leaving', 4)
    expect((await t.usage.view()).used).toEqual([
      { label: 'Raycast：我要走了', n: 4 },
      { label: 'Raycast：后台进度', n: 3 },
      { label: '主动说：后台的事等你定', n: 2, detail: '说了 2 · 攒了 0 · 没说 0' },
      { label: '主动说：后台的事做完了', n: 0, detail: '说了 0 · 攒了 0 · 没说 1' },
    ])
  })
})

describe('the file', () => {
  it('has dates, names, and numbers only, and only you may read it', async () => {
    const t = await made()
    for (const name of ALL_NAMES)
      t.usage.count(name)
    await t.usage.flush()
    expectOnlyNumbers(await readFile(join(t.dir, USAGE_FILE), 'utf8'))
    expect((await stat(join(t.dir, USAGE_FILE))).mode & 0o777).toBe(0o600)
    expect(await readdir(t.dir)).toEqual([USAGE_FILE])
  })

  it('is written at most once a minute', async () => {
    const t = await made()
    let writes = 0
    const usage = new Usage({ dir: t.dir, clock: t.clock, now: () => t.time.now, write: async () => void writes++ })
    usage.count('ask')
    t.clock.advance(WRITE_MS - 1)
    await flush()
    expect(writes).toBe(0)
    usage.count('ask')
    t.clock.advance(1)
    await usage.flush()
    expect(writes).toBe(1)
    t.clock.advance(WRITE_MS * 5)
    await usage.flush()
    expect(writes).toBe(1)
  })

  it.each(['', 'not json', '[]', '{"v":1,"era":0,"days":{"2027-01-02":{"title":"a window"}}}', '{"v":1,"era":0,"days":{"2027-01-02":{"ask":"x"}}}', '{"v":2,"era":0,"days":{}}', '{"v":1,"era":0,"days":{},"note":"x"}', `{"v":1,"era":0,"days":{}}${' '.repeat(1_000_001)}`])('starts anew when it is broken (%#)', async (text) => {
    const t = await made()
    await writeFile(join(t.dir, USAGE_FILE), text, { mode: 0o600 })
    expect((await t.usage.view()).used).toEqual([])
    t.usage.count('ask')
    await t.usage.flush()
    expect((await t.file()).days).toEqual({ '2027-01-02': { ask: 1 } })
  })

  it('does not write through a link', async () => {
    const t = await made()
    const other = join(t.dir, 'other')
    await writeFile(other, 'mine')
    await symlink(other, join(t.dir, USAGE_FILE))
    t.usage.count('ask')
    await t.usage.flush()
    expect(await readFile(other, 'utf8')).toBe('mine')
    expect((await t.file()).days).toEqual({ '2027-01-02': { ask: 1 } })
  })

  it('counts by the day of this Mac, also over midnight', async () => {
    const t = await made()
    t.time.now = new Date(2027, 0, 2, 23, 59, 59).getTime()
    t.usage.count('ask')
    t.time.now = new Date(2027, 0, 3, 0, 0, 1).getTime()
    t.usage.count('ask')
    await t.usage.flush()
    expect((await t.file()).days).toEqual({ '2027-01-02': { ask: 1 }, '2027-01-03': { ask: 1 } })
  })

  it('keeps 90 days, shows 30, and holds up when the clock is changed', async () => {
    const t = await made()
    const day = (ms: number) => localDay(ms)
    for (const ago of [KEPT_DAYS, KEPT_DAYS - 1, 30, 29]) {
      t.time.now = noon(2 - ago)
      t.usage.count('ask')
    }
    t.time.now = noon(2)
    t.usage.count('ask')
    await t.usage.flush()
    expect(Object.keys((await t.file()).days)).toEqual([day(noon(2 - 89)), day(noon(2 - 30)), day(noon(2 - 29)), day(noon(2))])
    expect((await t.usage.view()).used).toEqual([{ label: '问夏目', n: 2 }])
    // Set back a week: the later day stays in the file, and is not in the numbers of the last 30 days.
    t.time.now = noon(-5)
    t.usage.count('ask')
    await t.usage.flush()
    expect(Object.keys((await t.file()).days)).toContain(day(noon(2)))
    expect((await t.usage.view()).used).toEqual([{ label: '问夏目', n: 3 }])
    // Right again: the day of four weeks and a day ago is out of the last 30 now.
    t.time.now = noon(2)
    expect((await t.usage.view()).used).toEqual([{ label: '问夏目', n: 3 }])
  })

  it('loses nothing when two write at the same time', async () => {
    const a = await made()
    const b = await made({ dir: a.dir })
    for (let round = 0; round < 5; round++) {
      a.usage.count('ask')
      b.usage.count('ask')
      b.usage.count('wake')
      await Promise.all([a.usage.flush(), b.usage.flush()])
    }
    expect((await a.file()).days).toEqual({ '2027-01-02': { ask: 10, wake: 5 } })
  })

  it('takes away a lock that was left', async () => {
    const t = await made()
    await writeFile(join(t.dir, 'usage.lock'), '')
    const old = new Date(Date.now() - 60_000)
    await utimes(join(t.dir, 'usage.lock'), old, old)
    t.usage.count('ask')
    await t.usage.flush()
    expect((await t.file()).days).toEqual({ '2027-01-02': { ask: 1 } })
  })

  it('keeps the counts while the disk is full, and the old file as it was', async () => {
    const t = await made()
    t.usage.count('ask')
    await t.usage.flush()
    const full = { on: true }
    const real = await made({ dir: t.dir })
    const usage = new Usage({
      dir: t.dir,
      clock: t.clock,
      now: () => t.time.now,
      write: async (dir, name, text) => {
        if (full.on)
          throw Object.assign(new Error('full'), { code: 'ENOSPC' })
        await writeFile(join(dir, name), text)
      },
    })
    usage.count('ask')
    await expect(usage.flush()).rejects.toThrow('full')
    expect((await real.file()).days).toEqual({ '2027-01-02': { ask: 1 } })
    usage.count('ask')
    full.on = false
    await usage.flush()
    expect((await real.file()).days).toEqual({ '2027-01-02': { ask: 3 } })
  })
})

describe('the switch and the button', () => {
  it('writes no count while it is off, also after a new start', async () => {
    const t = await made()
    t.usage.count('ask')
    await t.usage.setOn(false)
    const before = await readFile(join(t.dir, USAGE_FILE), 'utf8')
    t.usage.count('ask')
    t.clock.advance(WRITE_MS)
    await t.usage.flush()
    const again = await made({ dir: t.dir })
    again.usage.count('ask')
    await again.usage.flush()
    expect(await readFile(join(t.dir, USAGE_FILE), 'utf8')).toBe(before)
    expect((await again.usage.view()).on).toBe(false)
    await again.usage.setOn(true)
    again.usage.count('ask')
    await again.usage.flush()
    expect((await again.file()).days).toEqual({ '2027-01-02': { ask: 2 } })
    expect((await stat(join(t.dir, SWITCH_FILE))).mode & 0o777).toBe(0o600)
  })

  it('leaves no old number after a clear, also none of another process that still waits', async () => {
    const a = await made()
    const b = await made({ dir: a.dir })
    a.usage.count('ask', 7)
    await a.usage.flush()
    await b.usage.load()
    b.usage.count('wake', 5)
    a.usage.count('pet', 3)
    await writeFile(join(a.dir, '.usage-left.tmp'), '{"ask":9}')
    await a.usage.clear()
    expect((await a.file()).days).toEqual({})
    await b.usage.flush()
    await a.usage.flush()
    expect((await a.file()).days).toEqual({})
    expect(await readdir(a.dir)).toEqual([USAGE_FILE])
  })

  it('takes the file away when a clear finds the disk full', async () => {
    const t = await made()
    t.usage.count('ask')
    await t.usage.flush()
    const usage = new Usage({
      dir: t.dir,
      clock: t.clock,
      now: () => t.time.now,
      write: async () => {
        throw new Error('full')
      },
    })
    await usage.clear()
    expect(await readdir(t.dir)).toEqual([])
  })

  it('writes what waits when it stops, and counts nothing after', async () => {
    const t = await made()
    t.usage.count('ask')
    await t.usage.dispose()
    t.usage.count('ask')
    await t.usage.flush()
    expect((await t.file()).days).toEqual({ '2027-01-02': { ask: 1 } })
    expect(t.clock.pending).toBe(0)
  })
})

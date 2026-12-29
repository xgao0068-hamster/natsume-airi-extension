import type { PrefsCheckout, ShownConflict, SyncResult } from './checkout'

import { describe, expect, it, vi } from 'vitest'

import { FakeClock, flush, MemoryLogger } from '../main/test-support'
import { conflictRows, EVERY_MS, FIRST_MS, noteOf, QUIET_MS, switchedOff, SyncSchedule, timeText } from './schedule'

function setup() {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const runs: Array<(result: SyncResult) => void> = []
  const view: { conflicts: ShownConflict[], problem?: SyncResult } = { conflicts: [] }
  const applied: string[][] = []
  const checkout = {
    sync: () => new Promise<SyncResult>(resolve => runs.push(resolve)),
    view: async () => view,
    choose: async () => true,
  } as unknown as PrefsCheckout
  const schedule = new SyncSchedule({ checkout, clock, logger, redraw: () => {}, applied: files => applied.push([...files]) })
  const finish = async (result: SyncResult = { state: 'ok', changed: [] }): Promise<void> => {
    runs.at(-1)!(result)
    await flush()
  }
  return { clock, logger, runs, view, applied, schedule, finish }
}

describe('when the settings are synced', () => {
  it('runs a minute after the start and every half hour', async () => {
    const t = setup()
    t.schedule.start()
    t.clock.advance(FIRST_MS - 1)
    expect(t.runs).toHaveLength(0)
    t.clock.advance(1)
    expect(t.runs).toHaveLength(1)
    await t.finish()
    t.clock.advance(EVERY_MS - FIRST_MS)
    expect(t.runs).toHaveLength(2)
    await t.finish()
    t.clock.advance(EVERY_MS)
    expect(t.runs).toHaveLength(3)
  })

  it('waits until the changes have stopped for a minute', () => {
    const t = setup()
    t.schedule.touched()
    t.clock.advance(QUIET_MS - 1)
    t.schedule.touched()
    t.clock.advance(QUIET_MS - 1)
    expect(t.runs).toHaveLength(0)
    t.clock.advance(1)
    expect(t.runs).toHaveLength(1)
  })

  it('runs one at a time, and once more for what came meanwhile', async () => {
    const t = setup()
    void t.schedule.run()
    void t.schedule.run()
    void t.schedule.run()
    expect(t.runs).toHaveLength(1)
    expect(t.schedule.panel().busy).toBe(true)
    await t.finish()
    expect(t.runs).toHaveLength(2)
    await t.finish()
    expect(t.runs).toHaveLength(2)
    expect(t.schedule.panel().busy).toBe(false)
  })

  it('gives the written files on, and logs file names and the kind of the result only', async () => {
    const t = setup()
    void t.schedule.run()
    await t.finish({ state: 'ok', changed: ['settings.json'] })
    expect(t.applied).toEqual([['settings.json']])
    t.view.conflicts = [{ id: 'x', file: 'private-vocab.json', path: ['words'], mine: ['MARKER-mine'], theirs: ['MARKER-theirs'] }]
    void t.schedule.run()
    await t.finish({ state: 'stopped', why: 'remote-removal', file: 'settings.json' })
    expect(t.logger.lines).toEqual([
      '[natsume] settings-sync state=ok files=settings.json',
      '[natsume] settings-sync state=stopped why=remote-removal files=settings.json',
    ])
    expect(t.schedule.panel().conflicts).toMatchObject([{ mine: '["MARKER-mine"]', theirs: '["MARKER-theirs"]' }])
  })

  it('does not log the message of an error', async () => {
    const logger = new MemoryLogger()
    const checkout = {
      sync: async () => {
        throw new Error('MARKER at /home/user/place')
      },
      view: async () => ({ conflicts: [] }),
    } as unknown as PrefsCheckout
    await new SyncSchedule({ checkout, clock: new FakeClock(), logger, redraw: () => {}, applied: () => {} }).run()
    expect(logger.text).not.toContain('MARKER')
  })

  it('runs nothing after it is stopped', () => {
    const t = setup()
    t.schedule.start()
    t.schedule.touched()
    t.schedule.stop()
    t.clock.advance(EVERY_MS * 2)
    expect(t.runs).toHaveLength(0)
  })
})

describe('the switch that turns the sync off', () => {
  it('is on with any value of the variable', () => {
    expect(switchedOff({})).toBe(false)
    expect(switchedOff({ NATSUME_NO_SETTINGS_SYNC: '' })).toBe(false)
    for (const value of ['1', '0', 'true'])
      expect(switchedOff({ NATSUME_NO_SETTINGS_SYNC: value }), value).toBe(true)
  })

  it('does not look at the checkout or run, whatever asks for it, and says so', async () => {
    const clock = new FakeClock()
    const logger = new MemoryLogger()
    const checkout = { sync: vi.fn(), view: vi.fn(), choose: vi.fn() }
    const schedule = new SyncSchedule({ checkout: checkout as unknown as PrefsCheckout, clock, logger, redraw: () => {}, applied: () => {}, off: true })
    schedule.start()
    schedule.touched()
    clock.advance(EVERY_MS * 2)
    await schedule.run()
    await schedule.choose('x', 'mine')
    await schedule.refresh()
    for (const call of Object.values(checkout))
      expect(call).not.toHaveBeenCalled()
    expect(clock.pending).toBe(0)
    expect(schedule.panel()).toMatchObject({ on: false, busy: false, conflicts: [] })
    expect(schedule.panel().note).toContain('NATSUME_NO_SETTINGS_SYNC')
    expect(logger.lines).toEqual(['[natsume] settings-sync state=off why=switch'])
  })
})

describe('what the window is told', () => {
  it('says why it is off, and what was wrong', async () => {
    const t = setup()
    t.view.problem = { state: 'off', why: 'branch' }
    await t.schedule.refresh()
    expect(t.schedule.panel()).toMatchObject({ on: false, last: '还没有' })
    expect(t.schedule.panel().note).toContain('prefs 分支')
    expect(noteOf({ state: 'stopped', why: 'broken-file', file: 'settings.json' })).toContain('settings.json')
    expect(noteOf({ state: 'stopped', why: 'outside-settings' })).toContain('手动处理')
    expect(noteOf({ state: 'stopped', why: 'remote-removal', file: 'settings.json' })).toContain('settings.json')
    expect(noteOf({ state: 'stopped', why: 'staged' })).toContain('暂存')
    expect(noteOf({ state: 'offline', why: 'network' })).toContain('下次再试')
    expect(noteOf({ state: 'ok', changed: [] })).toBe('')
  })

  it('shows the values of a held item', () => {
    expect(conflictRows([
      { id: 'a', file: 'settings.json', path: ['desktop.sitMinutes'], theirs: 90 },
      { id: 'b', file: 'voice-vocabulary.json', path: ['apps', 'Example'], mine: ['x'.repeat(80)] },
    ])).toEqual([
      { id: 'a', file: '设置', item: '久坐提醒', mine: '（回到默认）', theirs: '90 分钟' },
      { id: 'b', file: '语音词表', item: 'apps › Example', mine: expect.stringMatching(/^\["x+…$/), theirs: '（删掉了）', comparison: expect.anything() },
    ])
    expect(timeText(new Date(2026, 0, 2, 3, 4).getTime())).toBe('1 月 2 日 03:04')
  })

  it('shows the first differing grapheme after a long shared prefix without logging the text', async () => {
    const t = setup()
    const prefix = '共'.repeat(56) + '👩‍💻'.repeat(30)
    const mine = [prefix + '甲']
    const theirs = [prefix + '乙']
    t.view.conflicts = [{ id: 'a', file: 'voice-vocabulary.json', path: ['apps', 'Example'], mine, theirs }]
    await t.schedule.refresh()
    const [row] = t.schedule.panel().conflicts
    expect(row!.mine).toContain('甲')
    expect(row!.theirs).toContain('乙')
    expect(row!.mine).toBe('…' + '👩‍💻'.repeat(20) + '甲"]')
    expect(row!.comparison).toEqual({
      position: 89,
      mine: ['["' + prefix, '甲', '"]'],
      theirs: ['["' + prefix, '乙', '"]'],
    })
    expect(t.logger.lines.join('')).not.toContain('共')
  })

  it('counts complete emoji at the limit and preserves both ends around a middle change', () => {
    const row = (length: number) => conflictRows([{
      id: 'a', file: 'voice-vocabulary.json', path: ['apps', 'Example'],
      mine: 'x'.repeat(length) + '👩‍💻' + 'y'.repeat(length),
      theirs: 'x'.repeat(length) + '👨‍💻' + 'y'.repeat(length),
    }])[0]!
    expect(row(28).comparison).toBeUndefined()
    const long = row(80)
    expect(long.mine).toBe('…' + 'x'.repeat(20) + '👩‍💻' + 'y'.repeat(37) + '…')
    expect(long.theirs).toBe('…' + 'x'.repeat(20) + '👨‍💻' + 'y'.repeat(37) + '…')
    expect(long.comparison?.mine.join('')).toBe(JSON.stringify('x'.repeat(80) + '👩‍💻' + 'y'.repeat(80)))
  })

  it('keeps empty strings distinct from a deleted entry or a reset', () => {
    const [entry, setting] = conflictRows([
      { id: 'a', file: 'voice-vocabulary.json', path: ['apps', 'Example'], mine: '' },
      { id: 'b', file: 'settings.json', path: ['listen.asr'], mine: '' },
    ])
    expect(entry).toMatchObject({ mine: '""', theirs: '（删掉了）' })
    expect(setting).toMatchObject({ mine: '（空）', theirs: '（回到默认）' })
  })

  it('names a held setting and its values as the window does', () => {
    const row = (key: string, mine: unknown, theirs: unknown) =>
      conflictRows([{ id: 'a', file: 'settings.json', path: [key], mine, theirs }])[0]
    expect(row('desktop.sitMinutes', 50, 0)).toMatchObject({ item: '久坐提醒', mine: '50 分钟', theirs: '0 分钟' })
    expect(row('listen.asr', 'whisper', 'soniox')).toMatchObject({ item: '识别', mine: '只用本机', theirs: '先用 Soniox' })
    expect(row('desktop.greet', true, false)).toMatchObject({ item: '早上打招呼', mine: '开', theirs: '关' })
    expect(row('desktop.dinner', '', '18:00-20:00')).toMatchObject({ item: '晚饭时段', mine: '（空）', theirs: '18:00-20:00' })
    expect(row('listen.voiceprintMin', 0.3, 0.4)).toMatchObject({ mine: '0.3', theirs: '0.4' })
  })

  it('keeps the key or the JSON text where the window has no name or wording for it', () => {
    expect(conflictRows([
      { id: 'a', file: 'settings.json', path: ['example.unknown'], mine: 'x', theirs: true },
      { id: 'b', file: 'settings.json', path: ['desktop.greet'], mine: 'yes', theirs: false },
      { id: 'c', file: 'settings.json', path: ['desktop.appModes', 'com.example.app'], mine: 'quiet', theirs: 'more' },
      { id: 'd', file: 'example.json', path: ['desktop.greet'], mine: true },
    ])).toMatchObject([
      { item: 'example.unknown', mine: '"x"', theirs: 'true' },
      { item: '早上打招呼', mine: '"yes"', theirs: '关' },
      { item: 'desktop.appModes › com.example.app', mine: '"quiet"', theirs: '"more"' },
      { file: 'example.json', item: 'desktop.greet', mine: 'true', theirs: '（删掉了）' },
    ])
  })
})

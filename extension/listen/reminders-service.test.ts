/**
 * Reminder permissions (PRO-1411) and the skill `add_event` (PRO-1340).
 */
import type { HelperResult } from '../watch/agenda'

import { describe, expect, it, vi } from 'vitest'

import { CALENDAR_PANE, createReminderService } from './reminders-service'

/** The helper answers with local times, and her line reads them as local. */
const START = new Date(2026, 10, 8, 15, 0).getTime() / 1000
const DENIED_LINE = '没有日历的权限：在系统设置的「隐私与安全性」→「日历」里给「夏目提醒（AIRI）」开「完全访问」。'
const added = (extra: Record<string, unknown> = {}): HelperResult =>
  ({ ok: true, data: { access: 'full', calendar: '日历', start: START, end: START + 3600, allDay: false, ...extra } })

function rig(answer: HelperResult = added()) {
  const run = vi.fn(async (_args: string[]) => answer)
  const log = vi.fn()
  const calendarChanged = vi.fn()
  const openSettings = vi.fn()
  const { skills, service, refresh } = createReminderService({
    run,
    log,
    now: () => new Date(2026, 10, 7, 12),
    config: () => ({ voiceAdd: true, eventMinutes: 60, eventAlert: 10 }),
    calendarChanged,
    openSettings,
  })
  const add = (args: Record<string, unknown>) => new Promise<{ worked: boolean, line?: string }>(resolve =>
    skills.find(skill => skill.name === 'add_event')!.run(args, (worked, line) => resolve({ worked, ...(line === undefined ? {} : { line }) })))
  /** The length that the helper was given. */
  const minutes = () => {
    const args = run.mock.calls.at(-1)![0]
    return args[args.indexOf('--minutes') + 1]
  }
  const reminder = (action: 'today' | 'add') => new Promise<string | undefined>((resolve) => {
    const done = (result: unknown, error?: unknown) => resolve(result ? undefined : service.errorText(error))
    if (action === 'today')
      service.today(done)
    else
      service.add({ title: '交报告' }, done)
  })
  return { run, log, calendarChanged, openSettings, add, minutes, skills, reminder, refresh, service }
}

const unasked: HelperResult = { ok: false, error: 'denied', detail: 'undetermined' }
const request = ['auth', '--request', '--entity', 'reminders']
const flush = () => new Promise<void>(resolve => setImmediate(resolve))

describe('reminder permissions', () => {
  it('points to the current log when adding a reminder fails', async () => {
    const r = rig({ ok: false, error: 'launch' })
    expect(await r.reminder('add')).toContain('打开日志')
    expect(r.log.mock.calls).toEqual([['reminder.launch-failed']])
  })

  for (const action of ['today', 'add'] as const) {
    const args = action === 'today' ? ['today'] : ['add', '--title', '交报告']

    it(`${action} asks only for Reminders and never repeats the command after a grant`, async () => {
      const r = rig({ ok: true, data: { reminders: 'full' } })
      r.run.mockResolvedValueOnce(unasked)
      expect(await r.reminder(action)).toBe('请在系统弹出的框里允许「夏目提醒（AIRI）」访问提醒事项，再说一遍。')
      await flush()
      expect(r.run.mock.calls.map(([argv]) => argv)).toEqual([args, request])
      expect(r.openSettings).not.toHaveBeenCalled()
    })

    it(`${action} opens the Reminders pane after a refusal without asking again`, async () => {
      const r = rig({ ok: false, error: 'denied', detail: 'denied' })
      expect(await r.reminder(action)).toBe('请在系统设置的「隐私与安全性」→「提醒事项」里允许「夏目提醒（AIRI）」访问提醒事项。')
      expect(r.openSettings.mock.calls).toEqual([['x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders']])
      expect(r.run.mock.calls.map(([argv]) => argv)).toEqual([args])
    })
  }

  it('shares a pending prompt between a query and an addition, and allows another attempt after a timeout', async () => {
    const r = rig(unasked)
    let finish!: (answer: HelperResult) => void
    const prompt = new Promise<HelperResult>((resolve) => { finish = resolve })
    r.run.mockImplementation(async ([command]) => command === 'auth' ? prompt : unasked)
    await r.reminder('today')
    await r.reminder('add')
    expect(r.run.mock.calls.map(([argv]) => argv)).toEqual([['today'], request, ['add', '--title', '交报告']])
    finish({ ok: false, error: 'timeout' })
    await flush()
    await r.reminder('today')
    expect(r.run.mock.calls.at(-1)![0]).toEqual(request)
  })

  it.each(['undetermined', 'denied'])('keeps startup silent when permission is %s', async (detail) => {
    const r = rig({ ok: false, error: 'denied', detail })
    r.refresh()
    await flush()
    expect(r.run.mock.calls.map(([argv]) => argv)).toEqual([['today']])
    expect(r.openSettings).not.toHaveBeenCalled()
  })

  it('still caches list names on startup and leaves other errors alone', async () => {
    const r = rig({ ok: false, error: 'timeout' })
    r.run.mockResolvedValueOnce({ ok: true, data: { lists: ['工作'], default: '工作' } })
    r.refresh()
    await flush()
    expect(r.service.lists()).toEqual(['工作'])
    expect(r.service.defaultList).toBe('工作')
    expect(await r.reminder('today')).toBe('提醒事项没有回话（超时）。')
    expect(r.openSettings).not.toHaveBeenCalled()
    expect(r.run).toHaveBeenCalledTimes(2)
  })
})

describe('an event by voice', () => {
  it('is a skill that needs a title and a start, and says where the alarms and reminders begin', () => {
    const [skill] = rig().skills
    expect(skill!.name).toBe('add_event')
    expect(skill!.description).toContain('set_alarm')
    expect(skill!.description).toContain('add_reminder')
    expect(skill!.required).toEqual(['title', 'start'])
  })

  it('is made with the default length and early alert, and the calendar is looked at again', async () => {
    const r = rig()
    expect(await r.add({ title: ' 开会 ', start: '2026-11-08 15:00', location: '三楼' }))
      .toEqual({ worked: true, line: '记进日历了：开会 · 11-08 15:00–16:00' })
    expect(r.run.mock.calls.map(([args]) => args)).toEqual([
      ['addEvent', '--title', '开会', '--start', '2026-11-08 15:00', '--minutes', '60', '--alert', '10', '--location', '三楼'],
    ])
    expect(r.calendarChanged).toHaveBeenCalledTimes(1)
  })

  it('says the whole day of one without a time', async () => {
    const r = rig(added({ allDay: true }))
    expect((await r.add({ title: '出游', start: '2026-11-08' })).line).toBe('记进日历了：出游 · 11-08 全天')
  })

  it('says the same when the calendar may only be written, and has the permission looked at', async () => {
    const r = rig(added({ access: 'write' }))
    expect(await r.add({ title: '开会', start: '2026-11-08 15:00' }))
      .toEqual({ worked: true, line: '记进日历了：开会 · 11-08 15:00–16:00' })
    expect(r.calendarChanged).toHaveBeenCalledTimes(1)
  })

  it('names where to grant Calendars when refused, opens that page, and has the permission looked at', async () => {
    const r = rig({ ok: false, error: 'denied', detail: 'denied' })
    expect(await r.add({ title: '开会', start: '2026-11-08 15:00' })).toEqual({ worked: false, line: DENIED_LINE })
    expect(r.openSettings.mock.calls).toEqual([[CALENDAR_PANE]])
    expect(r.calendarChanged).toHaveBeenCalledTimes(1)
  })

  it('asks macOS when it never asked: the page of the settings does not list it yet', async () => {
    const r = rig({ ok: false, error: 'denied', detail: 'undetermined' })
    const answer = await r.add({ title: '开会', start: '2026-11-08 15:00' })
    expect(answer.worked).toBe(false)
    expect(answer.line).toContain('系统弹出的框里允许「夏目提醒（AIRI）」')
    expect(r.run.mock.calls.at(-1)![0]).toEqual(['auth', '--request', '--entity', 'events'])
    expect(r.openSettings).not.toHaveBeenCalled()
    // Once at the refusal, and once after your answer.
    await vi.waitFor(() => expect(r.calendarChanged).toHaveBeenCalledTimes(2))
  })

  it('leaves the calendar alone after another failure', async () => {
    const r = rig({ ok: false, error: 'timeout' })
    expect((await r.add({ title: '开会', start: '2026-11-08 15:00' })).worked).toBe(false)
    expect(r.calendarChanged).not.toHaveBeenCalled()
    expect(r.openSettings).not.toHaveBeenCalled()
  })

  it('takes a length of 0 as 0, and the default only for what is no number', async () => {
    const r = rig()
    for (const [given, taken] of [[0, '0'], ['0', '0'], [90, '90'], ['90', '90'], [45.9, '45'], [undefined, '60'], [null, '60'], ['', '60'], ['一会儿', '60']] as const) {
      await r.add({ title: '开会', start: '2026-11-08 15:00', minutes: given })
      expect(r.minutes(), JSON.stringify(given)).toBe(taken)
    }
  })

  it('asks back without a title or a time, and makes nothing', async () => {
    const r = rig()
    for (const args of [{ title: '开会' }, { title: '开会', start: '' }, { title: '开会', start: '明天三点' }, { title: ' ', start: '2026-11-08 15:00' }])
      expect(await r.add(args), JSON.stringify(args)).toEqual({ worked: false, line: '什么时候、什么事？没听清。' })
    expect(r.run).not.toHaveBeenCalled()
    expect(r.calendarChanged).not.toHaveBeenCalled()
  })
})

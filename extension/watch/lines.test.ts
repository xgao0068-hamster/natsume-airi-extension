/** The cases of the lines and of the times in `natsume-desktop_spec.lua`, ported one by one. */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { at } from './test-support'
import { batteryCross, dayKey, firstEvent, inBedWindow, LINE_TABLE, Lines, mealRange, outEvent, parseHM, season, teaTime } from './lines'

const lines = new Lines()

describe('her lines', () => {
  it('are those of lines.lua', async () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
    const source = await readFile(join(root, 'extension', 'legacy-fixtures', 'plugins', 'natsume-desktop', 'lines.lua'), 'utf8')
    const body = /\nL\.LINES = \{\n([\s\S]*?)\n\}/.exec(source)![1]!
    const rows = [...body.matchAll(/\{ "([^"]+)", "[^"]*", "([^"]*)" \}/g)].map(match => [match[1], match[2]])
    expect(LINE_TABLE.map(row => [...row])).toEqual(rows)
  })

  it('greets with the weather and the first event', () => {
    const weather = { text: '小雨', min: 12.2, max: 16.6, rain: 70 }
    expect(lines.greet(weather, { title: '组会', start: at(10) })).toBe('……早。今天小雨，12–17 度，带伞。第一件事是 10:00 的组会。')
  })

  it('greets without an event or weather, and takes no umbrella on a clear day', () => {
    expect(lines.greet(undefined, 'empty')).toBe('……早。今天没排日程，别睡回去。')
    expect(lines.greet({ text: '晴', min: 20, max: 28, rain: 10 }, 'empty')).toBe('……早。今天晴，20–28 度。今天没排日程，别睡回去。')
  })

  it('says another line for more than an hour away', () => {
    expect(lines.back(55 * 60)).toBe('回来了。')
    expect(lines.back(61 * 60)).toBe('去了一个多小时。')
  })

  it('tells you to sleep, with or without the next event', () => {
    expect(lines.bedtime(at(0, 40, 3), { title: '组会', start: at(10, 0, 3) })).toBe('……都 00:40 了。今天 10 点有组会。早点休息吧。')
    expect(lines.bedtime(at(0, 40, 3), { title: '组会', start: at(10, 30, 3) })).toBe('……都 00:40 了。今天 10:30 有组会。早点休息吧。')
    expect(lines.bedtime(at(0, 40, 3), undefined)).toBe('……都 00:40 了。早点休息吧。')
    expect(lines.bedtimeChat(at(0, 40, 3))).toBe('……都 00:40 了。还在聊？')
    expect(lines.bedtime(at(0, 40, 3), undefined, '今天专注了 75 分钟。')).toBe('……都 00:40 了。今天专注了 75 分钟。早点休息吧。')
  })

  it('uses the local date across month and year boundaries and respects the prefix', () => {
    const custom = new Lines()
    custom.overrides = { bedtime: '已经 {时间} 了。' }
    for (const month of [10, 11]) {
      const event = { start: new Date(2027, month + 1, 1, 10).getTime() / 1000, title: '组会' }
      const before = new Date(2027, month + 1, 0, 23, 40).getTime() / 1000
      const after = new Date(2027, month + 1, 1, 0, 40).getTime() / 1000
      expect(custom.bedtime(before, event)).toBe('已经 23:40 了。明天 10 点有组会。早点休息吧。')
      expect(custom.bedtime(after, event)).toBe('已经 00:40 了。今天 10 点有组会。早点休息吧。')
    }
    custom.overrides = { bedtime: '-' }
    expect(custom.bedtime(at(0, 40), undefined)).toBeUndefined()
  })

  it('has the lines of sitting, the battery, and the network', () => {
    expect(lines.sit(50)).toBe('都坐了 50 分钟了。起来走走？')
    expect(lines.battery(20)).toBe('电量 20%。去插电。')
    expect(lines.battery(10)).toBe('10% 了，再不插就关机了。')
    expect(lines.battery('ac')).toBe('……接上了。')
    expect(lines.net(false)).toBe('网断了。')
    expect(lines.net(true)).toBe('网好了。')
  })

  it('warns of the battery only on the way down over 20 and 10', () => {
    expect(batteryCross(21, 20)).toBe(20)
    expect(batteryCross(20, 19)).toBeUndefined()
    expect(batteryCross(11, 10)).toBe(10)
    expect(batteryCross(25, 9)).toBe(10)
    expect(batteryCross(9, 30)).toBeUndefined()
  })

  it('reads a meal time, and takes empty, reversed, or wrong as off', () => {
    expect(mealRange('11:30-13:30')).toEqual([690, 810])
    for (const text of ['', '13:30-11:30', '午饭'])
      expect(mealRange(text), text).toBeUndefined()
    expect(lines.t('meal.back')).toBe('回来了。吃的什么？')
    expect(lines.t('meal.lunch')).toBe('……午饭呢？')
  })

  it('serves tea only from 14:30 to 16:30', () => {
    expect(teaTime(14 * 60 + 30)).toBe(true)
    expect(teaTime(16 * 60 + 29)).toBe(true)
    expect(teaTime(16 * 60 + 30)).toBe(false)
    expect(teaTime(10 * 60)).toBe(false)
    expect(lines.t('tea.sit')).toBe('红茶好了。起来陪我喝一杯？')
  })

  it('takes the last event outside, with a place, that ended while you were away', () => {
    const events = [
      { title: '看牙', start: at(9, 30), end: at(10, 30), loc: '市中心诊所' },
      { title: '组会', start: at(10), end: at(11), loc: 'https://zoom.us/j/1' },
      { title: '线上课', start: at(10), end: at(11, 30), loc: '教室', link: true },
      { title: '取快递', start: at(11), end: at(11, 20), loc: '驿站' },
      { title: '下午的', start: at(13), end: at(14), loc: '公司' },
      { title: '全天', allDay: true, start: at(0), end: at(11), loc: '家' },
    ]
    expect(outEvent(events, at(9), at(12))?.title).toBe('取快递')
    expect(lines.outBack(events[3]!)).toBe('回来了。取快递顺利吗？')
    expect(outEvent(events, at(13), at(13, 30))).toBeUndefined()
  })

  it('adds the solar term of today to the greeting', () => {
    expect(season('2026-11-07')).toBe('今天立冬。')
    expect(season('2026-11-20')).toBeUndefined()
    expect(lines.greet(undefined, 'empty', '今天立冬。')).toBe('……早。今天没排日程，别睡回去。今天立冬。')
  })

  it('can be changed or switched off, with the variables filled', () => {
    const changed = new Lines()
    changed.overrides = { 'sit': '{分钟} 分钟了，起来。', 'net.down': '-', 'study.start': '开始吧。' }
    expect(changed.sit(50)).toBe('50 分钟了，起来。')
    expect(changed.net(false)).toBeUndefined()
    expect(changed.net(true)).toBe('网好了。')
    expect(changed.fix('……开始了。我在旁边看书。')).toBe('开始吧。')
    expect(changed.fix('不是任何一句')).toBe('不是任何一句')
    changed.overrides = {}
    expect(changed.sit(50)).toBe('都坐了 50 分钟了。起来走走？')
  })
})

describe('the times', () => {
  it('turns the day of the greeting at 4, and of the bedtime line at noon', () => {
    expect(dayKey(at(0, 20, 3), 4)).toBe('2026-11-02')
    expect(dayKey(at(8, 12, 3), 4)).toBe('2026-11-03')
    expect(dayKey(at(0, 40, 3), 12)).toBe('2026-11-02')
    expect(dayKey(at(23, 50, 2), 12)).toBe('2026-11-02')
  })

  it('has a bedtime from 00:30 or 23:30 to 5, and takes a wrong time as off', () => {
    const bed = parseHM('00:30')
    expect(bed).toBe(30)
    expect(inBedWindow(40, bed)).toBe(true)
    expect(inBedWindow(4 * 60 + 59, bed)).toBe(true)
    expect(inBedWindow(5 * 60, bed)).toBe(false)
    expect(inBedWindow(23 * 60, bed)).toBe(false)
    const late = parseHM('23:30')
    expect(inBedWindow(23 * 60 + 40, late)).toBe(true)
    expect(inBedWindow(60, late)).toBe(true)
    expect(inBedWindow(12 * 60, late)).toBe(false)
    expect(parseHM('25:00')).toBeUndefined()
    expect(parseHM('')).toBeUndefined()
    expect(inBedWindow(40, undefined)).toBe(false)
  })

  it('takes the first event, without all-day, past, or declined ones', () => {
    const now = at(8)
    const events = [
      { title: '节日', start: at(0), allDay: true },
      { title: '早会', start: at(7) },
      { title: '拒了', start: at(9), declined: true },
      { title: '组会', start: at(10) },
      { title: '晚课', start: at(19) },
    ]
    expect(firstEvent(events, now)?.title).toBe('组会')
    expect(firstEvent(events, now, at(9, 30))).toBeUndefined()
  })
})

/** The cases of `hammerspoon/plugins/natsume/ja_spec.lua`, so one Chinese line gets the same Japanese. */
import { describe, expect, it } from 'vitest'

import { Lines } from '../watch/lines'
import { Japanese, LINES, luaPattern } from './ja'

const at = (hour: number, minute = 0) => () => new Date(2026, 10, 7, hour, minute)
const fixed = (hour = 12) => new Japanese({ vary: () => false, now: at(hour) })

describe('whole sentences', () => {
  it('voices only the two tea lines and the timed focus question among break reminders', () => {
    const ja = fixed()
    const lines = new Lines()
    expect(ja.say(lines.t('tea.sit')!)).toBe('紅茶、淹れたよ。ちょっと立って、一緒に飲まない？')
    expect(ja.say(lines.t('tea.menu')!)).toBe('はい、紅茶。飲んでみて？')
    expect(ja.say(lines.t('study.done', { minutes: 25 })!)).toBe('25分たったよ。どこまで進んだ？')
    expect(ja.say(lines.sit(50)!)).toBeUndefined()
    expect(ja.say(lines.t('notice.rough')!)).toBeUndefined()

    // Saved overrides can still contain the previous defaults.
    lines.overrides = {
      'tea.sit': '……泡了红茶。站起来，过来喝。',
      'tea.menu': '……泡好了。喝吧，不苦。',
      'study.done': '{分钟} 分钟到了。推进了多少？',
    }
    for (const key of Object.keys(lines.overrides))
      expect(ja.say(lines.t(key, { minutes: 25 })!), key).toBeUndefined()
  })

  it('says the line of the table, and ignores ASCII white space around it', () => {
    const ja = fixed()
    expect(ja.say('好了。')).toBe('できたよ。')
    expect(ja.say('……别摸头。')).toBe('……頭、撫でないで。')
    expect(ja.say('在 Warp 里打开了。')).toBe('Warpで開いたよ。')
    expect(ja.say('……在呢，什么事？')).toBe('……いるよ。なに？')
    expect(ja.say('  记下了。\n')).toBe('メモしたよ。')
    expect(ja.say('打开了。')).toBe('開いたよ。')
  })

  it('says the first way of each line of the table when the ways do not take turns', () => {
    for (const [chinese, japanese] of Object.entries(LINES))
      expect(fixed().say(chinese), chinese).toBe(japanese)
  })
})

describe('sentences with a name', () => {
  it('fills in the name, with the reading of a Chinese name', () => {
    const ja = fixed()
    expect(ja.say('打开 Safari 了。')).toBe('Safariを開いたよ。')
    expect(ja.say('打开 哔哩哔哩 了。')).toBe('ビリビリを開いたよ。')
    expect(ja.say('打开 Visual Studio Code 了。')).toBe('Visual Studio Codeを開いたよ。')
    expect(ja.say('打开 100% App 了。')).toBe('100% Appを開いたよ。')
    expect(ja.say('打不开 Xcode。')).toBe('Xcodeは開けない。')
    expect(ja.say('关掉了 微信。')).toBe('WeChatを閉じたよ。')
    expect(ja.say('强制结束了 Chrome。')).toBe('Chromeを強制終了したよ。')
    expect(ja.say('Docker 没结束掉。')).toBe('Docker、終わらなかった。')
    expect(ja.say('今天还有 12 件事。')).toBe('今日はあと12件。')
    expect(ja.say('到点了：交作业')).toBe('時間だよ。')
  })

  it('says the line without a name for a Chinese name that has no reading', () => {
    const ja = fixed()
    expect(ja.say('打开 测试用的应用 了。')).toBe('アプリ、開いたよ。')
    expect(ja.say('打不开 Test助手。')).toBe('そのアプリは開けない。')
    const all = ja.all('打开 测试用的应用 了。')
    expect(all).toHaveLength(2)
    expect(all.join()).not.toContain('测试')
  })

  it('has no Japanese for a line that is in no table', () => {
    const ja = fixed()
    for (const text of ['今天天气不错。', '打开Safari了。', '今天还有 几 件事。', '', 'constructor'])
      expect(ja.say(text), text).toBeUndefined()
    expect(ja.all('今天天气不错。')).toEqual([])
  })
})

describe('the ways of one sentence', () => {
  it('takes turns, and never the same one twice in a row', () => {
    const ja = new Japanese({ now: at(12) })
    const seen = new Set<string>()
    let before: string | undefined
    for (let i = 0; i < 60; i += 1) {
      const said = ja.say('好了。')!
      expect(said).not.toBe(before)
      seen.add(said)
      before = said
    }
    expect([...seen].sort()).toEqual(['できたよ。', 'はい、できた。', '終わったよ。'].sort())
  })

  it('picks a way of a part of the day only in that part', () => {
    const late = 'Safariね。……もう遅いけど。'
    const collect = (hour: number) => {
      const ja = new Japanese({ now: at(hour) })
      return new Set(Array.from({ length: 80 }, () => ja.say('打开 Safari 了。')))
    }
    expect(collect(12).has(late)).toBe(false)
    expect(collect(1).has(late)).toBe(true)
    expect(fixed().all('打开 Safari 了。')).toHaveLength(5)
  })

  it('knows the parts of the day at their ends and over midnight', () => {
    const periods = (hour: number, minute = 0) => fixed().periods(new Date(2026, 10, 7, hour, minute))
    expect(periods(5).has('morning')).toBe(true)
    expect(periods(4, 59).has('lateNight')).toBe(true)
    expect(periods(23, 59).has('night')).toBe(true)
    expect(periods(0).has('night')).toBe(false)
  })
})

describe('a Lua pattern', () => {
  it('reads the part of the syntax that the tables use', () => {
    expect(luaPattern('^还有 %d+ 分钟：.*。$').test('还有 5 分钟：周会。')).toBe(true)
    expect(luaPattern('^100%% (.+)$').exec('100% ok')?.[1]).toBe('ok')
  })

  it('refuses a part that it would read in another way', () => {
    for (const pattern of ['%a+', '[ab]', 'a-'])
      expect(() => luaPattern(pattern), pattern).toThrow()
  })
})

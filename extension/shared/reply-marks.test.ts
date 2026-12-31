import { describe, expect, it } from 'vitest'

import { recoveredSpeech, stripControlMarks } from './reply-marks'

const HEAD = '<|ACT {"emotion":"neutral"}'
const REPLY = '纸船顺着小溪漂走了。'

const spoken = (speech: string): object => ({ categorization: { speech, reasoning: '虚构的思考' } })

describe('stripControlMarks', () => {
  it.each(['|>', '>', '|', ''])('removes a mark that ends with "%s"', (close) => {
    expect(stripControlMarks(`${HEAD}${close}${REPLY}`)).toBe(REPLY)
    expect(stripControlMarks(`前半句。${HEAD}${close}后半句。`)).toBe('前半句。后半句。')
  })

  it('finds the end by the brackets, and not by those in a string', () => {
    expect(stripControlMarks(`<|ACT {"motion":"a}|>b","n":{"x":1}}>${REPLY}`)).toBe(REPLY)
    expect(stripControlMarks(`<|CALL ["wave",{"times":2}]|${REPLY}`)).toBe(REPLY)
  })

  it('keeps the text up to a later closed mark', () => {
    expect(stripControlMarks(`${HEAD}>${REPLY}<|DELAY:1|>完。`)).toBe(`${REPLY}完。`)
  })

  it.each([
    'a <| b，c > d',
    '{"emotion":"neutral"}',
    '<|ACT {"emotion":',
    '<|unfinished',
    '写法是 `<|ACT {"emotion":"happy"}` 这样。',
    '```\n<|ACT {"emotion":"happy"}>\n```',
  ])('keeps the normal text %j', (text) => {
    expect(stripControlMarks(text)).toBe(text)
  })

  it('does not eat a quote or a table on the next line', () => {
    expect(stripControlMarks(`${HEAD}\n> 引用`)).toBe('> 引用')
    expect(stripControlMarks(`${HEAD}\n| 表 |`)).toBe('| 表 |')
  })
})

describe('recoveredSpeech', () => {
  it('reads the speech only when the content has nothing to show', () => {
    expect(recoveredSpeech('', spoken(`${HEAD}>${REPLY}`))).toBe(REPLY)
    expect(recoveredSpeech('正常内容', spoken(`${HEAD}>${REPLY}`))).toBeUndefined()
  })

  it('drops the lone ">" that a fixed app can leave in the content', () => {
    expect(recoveredSpeech(`>${REPLY}`, spoken(`${HEAD}>${REPLY}`))).toBe(REPLY)
  })

  it('gives nothing for an empty speech, and never reads the reasoning', () => {
    expect(recoveredSpeech('', spoken(''))).toBeUndefined()
    expect(recoveredSpeech('', spoken(`${HEAD}>`))).toBeUndefined()
    expect(recoveredSpeech('', spoken('<think>虚构的思考'))).toBeUndefined()
    expect(recoveredSpeech('', { categorization: { reasoning: '虚构的思考' } })).toBeUndefined()
    expect(recoveredSpeech('', {})).toBeUndefined()
  })
})

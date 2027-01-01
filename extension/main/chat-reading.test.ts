import { describe, expect, it } from 'vitest'

import { checkedJapanese, cleanAnswer, firstSentences, isJapanese } from './chat-reading'
import { readAiriOfficialVoice } from './airi-chat-state'

/** All words are made up. */
describe('the text of a reading (PRO-1585)', () => {
  it('drops reasoning, marks, code, links, and the signs of Markdown', () => {
    const answer = '<think>想一想</think><|ACT {"emotion":"happy"}|>## 做法\n- 看 [说明](https://example.com/a)\n```sh\nls\n```\n**好了**'
    expect(cleanAnswer(answer)).toBe('做法\n看 说明\n（代码）\n好了')
  })

  it('knows a Japanese answer from a Chinese one', () => {
    expect(isJapanese('今日はいい天気だね。')).toBe(true)
    expect(isJapanese('今天是晴天。')).toBe(false)
    expect(isJapanese('这个词日语说「ありがとう」，意思是感谢你帮忙。')).toBe(false)
  })

  it('takes at most two sentences and not too many characters', () => {
    expect(firstSentences('一つ。二つ。三つ。')).toBe('一つ。二つ。')
    expect(Array.from(firstSentences('あ'.repeat(300))).length).toBe(120)
  })

  it('wants kana and no simplified character', () => {
    expect(checkedJapanese('「うん、そうだね。」')).toBe('うん、そうだね。')
    expect(checkedJapanese('了解。')).toBeUndefined()
    expect(checkedJapanese('这个だね。')).toBeUndefined()
  })
})

describe('the official voice as the page says it (PRO-1585)', () => {
  it.each([[null, 'off'], ['speech-noop', 'off'], ['"speech-noop"', 'off'], ['some-provider', 'on']])('reads %s as %s', (stored, word) => {
    const scope = globalThis as unknown as { localStorage?: unknown }
    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => stored } })
    try {
      expect(readAiriOfficialVoice()).toBe(word)
    }
    finally {
      if (before)
        Object.defineProperty(globalThis, 'localStorage', before)
      else
        delete scope.localStorage
    }
  })
})

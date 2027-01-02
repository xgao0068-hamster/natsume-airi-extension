import { describe, expect, it } from 'vitest'

import { answerText, echoedQuestion, stripControlMarks } from './answer'

describe('answerText', () => {
  it('reads a string content and a list of parts', () => {
    expect(answerText({ message: { role: 'assistant', content: '你好' } })).toBe('你好')
    expect(answerText({ message: { content: [{ type: 'text', text: 'a' }, { type: 'image_url', text: 'no' }, { type: 'text', text: 'b' }] } })).toBe('ab')
  })

  it('does not read a message of another role, or without text', () => {
    expect(answerText({ message: { role: 'user', content: 'x' } })).toBeUndefined()
    expect(answerText({ message: { role: 'assistant', content: '' } })).toBeUndefined()
    expect(answerText({ message: { role: 'assistant', content: [{ type: 'image_url' }] } })).toBeUndefined()
    expect(answerText({ message: { role: 'assistant', content: '<|ACT {"x":1}|>' } })).toBeUndefined()
    expect(answerText(null)).toBeUndefined()
    expect(answerText({})).toBeUndefined()
  })

  it('does not cut a long text', () => {
    const long = 'a'.repeat(50_000)
    expect(answerText({ message: { content: long } })?.length).toBe(50_000)
  })
})

describe('stripControlMarks', () => {
  it('removes the marks of the stage and keeps the rest', () => {
    expect(stripControlMarks('甲<|ACT {"a":"b|c"}|>乙<|DELAY:1|>丙')).toBe('甲乙丙')
    expect(stripControlMarks('  a | b  ')).toBe('a | b')
  })
})

describe('echoedQuestion', () => {
  it('reads the text of the input that the stage echoes', () => {
    expect(echoedQuestion({ 'gen-ai:chat': { input: { type: 'input:text', data: { text: '问' } } } })).toBe('问')
    expect(echoedQuestion({ 'gen-ai:chat': { input: { data: {} } } })).toBeUndefined()
    expect(echoedQuestion({})).toBeUndefined()
  })
})

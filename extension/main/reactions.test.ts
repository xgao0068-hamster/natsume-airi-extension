import { describe, expect, it } from 'vitest'

import {
  BUBBLE_MAX_CHARS,
  bubbleText,
  bubbleTtlMs,
  DUPLICATE_WINDOW_MS,
  FACE_MIN_GAP_MS,
  faceForText,
  freshReactionState,
  planAnswer,
  planToolCall,
  speechDurationMs,
  TOOL_BUBBLE_GAP_MS,
} from './reactions'

describe('the face for a text', () => {
  it.each([
    ['已完成，搞定了', 'smile'],
    ['Done. All good.', 'smile'],
    ['这一步失败了，抱歉', 'sad'],
    ['Sorry, it failed.', 'sad'],
    ['居然是这样', 'surprised'],
    ['真的吗?!', 'surprised'],
    ['谢谢你', 'shy'],
    ['气死我了', 'angry'],
    ['好困，晚安', 'sleepy'],
  ])('takes %s as %s', (text, face) => {
    expect(faceForText(text)).toBe(face)
  })

  it('has no face for plain text', () => {
    expect(faceForText('今天的日程有三件事。')).toBeUndefined()
    expect(faceForText('')).toBeUndefined()
  })

  it('has no face when the matching word is negated', () => {
    expect(faceForText('没有成功')).toBeUndefined()
    expect(faceForText('这次没有出错')).toBeUndefined()
    expect(faceForText('不会失败的')).toBeUndefined()
    expect(faceForText('不要生气')).toBeUndefined()
    expect(faceForText('没能完成，失败了')).toBe('sad')
  })

  it('has no face when the words point two ways', () => {
    expect(faceForText('虽然失败了一次，但最后搞定了')).toBeUndefined()
  })
})

describe('the numbers of the bubble and the mouth', () => {
  it('grows with the text and stays inside the limits', () => {
    expect(speechDurationMs('好')).toBe(800)
    expect(speechDurationMs('字'.repeat(10))).toBe(2000)
    expect(speechDurationMs('字'.repeat(10_000))).toBe(20_000)
    // A character outside the basic plane counts once.
    expect(speechDurationMs('😀'.repeat(10))).toBe(2000)
  })

  it('keeps the bubble at least 2.5 seconds, and 0.3 seconds after the mouth', () => {
    expect(bubbleTtlMs(800)).toBe(2500)
    expect(bubbleTtlMs(10_000)).toBe(10_300)
    expect(bubbleTtlMs(20_000)).toBeLessThanOrEqual(60_000)
  })

  it('cuts a long text by characters and adds an ellipsis', () => {
    const cut = bubbleText('😀'.repeat(300))
    expect(Array.from(cut)).toHaveLength(BUBBLE_MAX_CHARS)
    expect(cut.endsWith('…')).toBe(true)
    expect(bubbleText('  短  ')).toBe('短')
    expect(bubbleText('字'.repeat(BUBBLE_MAX_CHARS))).toBe('字'.repeat(BUBBLE_MAX_CHARS))
  })
})

describe('planning the reaction to an answer', () => {
  it('plans the face, the bubble, and the mouth in this order', () => {
    const steps = planAnswer(freshReactionState(), '搞定了', 0)
    expect(steps.map(step => step.kind)).toEqual(['expression', 'bubble', 'speech'])
  })

  it('plans no face for plain text', () => {
    const steps = planAnswer(freshReactionState(), '好的', 0)
    expect(steps.map(step => step.kind)).toEqual(['bubble', 'speech'])
  })

  it('plans nothing for an empty text, or for a repeat within the window', () => {
    const state = freshReactionState()
    expect(planAnswer(state, '   ', 0)).toEqual([])
    expect(planAnswer(state, '一句', 0)).not.toEqual([])
    expect(planAnswer(state, '一句', DUPLICATE_WINDOW_MS - 1)).toEqual([])
    expect(planAnswer(state, '一句', DUPLICATE_WINDOW_MS - 1 + DUPLICATE_WINDOW_MS)).not.toEqual([])
  })

  it('does not change the face again before the gap, and not to the same face while it is on', () => {
    const state = freshReactionState()
    expect(planAnswer(state, '搞定了', 0).map(step => step.kind)).toContain('expression')
    expect(planAnswer(state, '失败了', 1000).map(step => step.kind)).not.toContain('expression')
    // The gap has passed, and the face is another one.
    expect(planAnswer(state, '失败了，抱歉', FACE_MIN_GAP_MS).map(step => step.kind)).toContain('expression')
    // The same face again, while the stage still holds it.
    expect(planAnswer(state, '真的失败了', FACE_MIN_GAP_MS + 7000).map(step => step.kind)).not.toContain('expression')
    // After the hold, the same face is set again.
    expect(planAnswer(state, '又失败了一次', FACE_MIN_GAP_MS + 8000).map(step => step.kind)).toContain('expression')
  })

  it('does not use a tool name or arguments: a tool call has one fixed bubble in a gap', () => {
    const state = freshReactionState()
    const first = planToolCall(state, 0)
    expect(first).toHaveLength(1)
    expect(planToolCall(state, TOOL_BUBBLE_GAP_MS - 1)).toEqual([])
    expect(planToolCall(state, TOOL_BUBBLE_GAP_MS)).toHaveLength(1)
  })
})

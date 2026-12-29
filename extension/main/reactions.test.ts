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
    ['谢谢你', 'smile'],
    ['多谢帮忙。', 'smile'],
    ['Thanks for the help.', 'smile'],
    ['谢谢，你夸得我都不好意思了。', 'shy'],
    ['谢谢提醒，别太累了。', 'worried'],
    ['不用担心，谢谢。', 'smile'],
    ['谢谢，我没能完成。', 'sad'],
    ['谢谢，这次成功了。', 'smile'],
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
    expect(faceForText('谢谢你等我，这次没有成功。')).toBeUndefined()
    expect(faceForText('多谢帮忙，不过还没完成。')).toBeUndefined()
    expect(faceForText('谢谢，这次不太成功。')).toBeUndefined()
    expect(faceForText('多谢，这次没法完成。')).toBeUndefined()
    expect(faceForText('这次没有出错')).toBeUndefined()
    expect(faceForText('不会失败的')).toBeUndefined()
    expect(faceForText('不要生气')).toBeUndefined()
    expect(faceForText('不用多谢')).toBeUndefined()
    expect(faceForText('没能完成，失败了')).toBe('sad')
  })

  it('has no face when the words point two ways', () => {
    expect(faceForText('虽然失败了一次，但最后搞定了')).toBeUndefined()
    expect(faceForText('谢谢，虽然失败了一次，但最后搞定了')).toBeUndefined()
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

describe('code in an answer', () => {
  const plan = (text: string) => planAnswer(freshReactionState(), text, 0)

  it.each([
    ['返回值叫 `error`。', undefined],
    ['这次失败了，`success` 是字段名。', 'sad'],
    ['搞定了，`error` 是空的。', 'smile'],
    ['谢谢，`没有成功` 是示例。', 'smile'],
    ['`谢谢` 和 `😢!?`。别太累了。', 'worried'],
    ['这次成功了，但下一步失败了。`error`。', undefined],
    ['这里有个 `，这次成功了。', 'smile'],
    ['结果是 error。', 'sad'],
  ] as const)('reacts to the prose in %s', (text, face) => {
    expect(faceForText(text)).toBe(face)
    const durationMs = speechDurationMs(text)
    expect(plan(text)).toEqual([
      ...(face ? [{ kind: 'expression', name: face }] : []),
      { kind: 'bubble', text, ttlMs: bubbleTtlMs(durationMs) },
      { kind: 'speech', durationMs },
    ])
  })

  it.each([
    ['示例：\n```ts\nerror?', false],
    ['示例：\r\n~~~js\r\n😢？', false],
    ['> ```ts\n> error?', false],
    ['- ~~~ts\n  error?', false],
    ['看 `foo`：```ts\nerror?', false],
    ['示例：\n```\nerror?\n```\n~~~js\nsuccess!\n~~~\n继续吗？', true],
  ] as const)('waits only for a question outside the example in %s', (text, wait) => {
    const durationMs = speechDurationMs(text)
    expect(plan(text)).toEqual([
      { kind: 'bubble', text, ttlMs: bubbleTtlMs(durationMs) },
      { kind: 'speech', durationMs },
      ...(wait ? [{ kind: 'trigger', name: 'waiting', afterMs: durationMs }] : []),
    ])
  })

  it.each([
    '好啦~~~\n搞定了~~~\n继续吗？',
    '`id`~~~\n搞定了~~~\n继续吗？',
    'Markdown 用 ``` 开头。\n结尾也写 ```。\n搞定了，继续吗？',
  ])('does not treat a second mention of a fence as a closing line in %s', (text) => {
    const durationMs = speechDurationMs(text)
    expect(plan(text)).toEqual([
      { kind: 'expression', name: 'smile' },
      { kind: 'bubble', text, ttlMs: bubbleTtlMs(durationMs) },
      { kind: 'speech', durationMs },
      { kind: 'trigger', name: 'waiting', afterMs: durationMs },
    ])
  })

  it.each([
    '- ```ts\n  error\n  ```\n',
    '> ```ts\n> error\n> ```\n',
    '代码如下：```ts\nerror\n```\n',
    '看 `foo`：```ts\nerror\n```\n',
    '看这个```ts\nerror\n````\n',
    '用 ``` 包起来就行。\n```\nerror\n```\n',
    '示例：```error```',
    '好啦~~~',
  ])('keeps the reaction and question after %s', (example) => {
    const text = example + '搞定了。继续吗？'
    const steps = plan(text)
    expect(steps.filter(step => step.kind === 'expression')).toEqual([{ kind: 'expression', name: 'smile' }])
    expect(steps.at(-1)).toEqual({ kind: 'trigger', name: 'waiting', afterMs: speechDurationMs(text) })
  })

  it.each(['', '搞定了。'])('counts the original sentences and emoji after "%s"', (start) => {
    const prefix = start + '这里列出返回值和字段说明，代码如下。\n```ts\nerror!? 😢\n```\n'
    const text = prefix + '让我想想。'
    const afterMs = Math.round(speechDurationMs(text) * Array.from(prefix).length / Array.from(text).length)
    expect(plan(text).filter(step => step.kind === 'expression')).toEqual([
      ...(start ? [{ kind: 'expression', name: 'smile' }] : []),
      { kind: 'expression', name: 'thinking', afterMs, ...(!start ? { deferredFirst: true } : {}) },
    ])
  })

  it('uses the original inline punctuation and the visible character count for timing', () => {
    const prefix = '搞定了。' + '字'.repeat(120) + '`error😢!?'
    const text = prefix + '示例`，让我想想。' + '字'.repeat(100)
    const shown = bubbleText(text)
    const afterMs = Math.round(20_000 * Array.from(prefix).length / BUBBLE_MAX_CHARS)
    expect(plan(text)).toEqual([
      { kind: 'expression', name: 'smile' },
      { kind: 'bubble', text: shown, ttlMs: bubbleTtlMs(20_000) },
      { kind: 'speech', durationMs: 20_000 },
      { kind: 'expression', name: 'thinking', afterMs },
    ])
  })

  it('does not retime earlier prose for code outside the bubble', () => {
    const text = '这段是说明。搞定了。' + '字'.repeat(BUBBLE_MAX_CHARS)
    expect(plan(text + '`error`')).toEqual(plan(text))
  })

  it('pairs ticks beyond the bubble and keeps the full reply for thanks', () => {
    const prefix = '谢谢你。' + '字'.repeat(176) + '。'
    const text = prefix + '`error😢' + '字'.repeat(30) + '`。这次没有成功。'
    const shown = bubbleText(text)
    expect(plan(text)).toEqual([
      { kind: 'bubble', text: shown, ttlMs: bubbleTtlMs(20_000) },
      { kind: 'speech', durationMs: 20_000 },
    ])
  })
})

describe('the faces of PRO-1159', () => {
  it.each([
    ['看我的，小菜一碟', 'smug'],
    ['真是无语', 'speechless'],
    ['我好委屈', 'aggrieved'],
    ['注意身体，别太累', 'worried'],
    ['这可奇怪了', 'puzzled'],
    ['让我想想', 'thinking'],
    ['总算松了口气', 'relieved'],
    ['哼！', 'puffed'],
    ['嘿嘿，逗你的', 'mischief'],
    ['包在我身上', 'wink'],
    ['有点头晕', 'dizzy'],
  ])('takes %s as %s', (text, face) => {
    expect(faceForText(text)).toBe(face)
  })

  it('does not take a negated new word', () => {
    expect(faceForText('不用担心')).toBeUndefined()
  })

  it('checks the whole answer before smiling at a sentence of thanks', () => {
    const detail = '文件还是原来的那一份，我留下了改好的部分，你先看看要不要再试。'
    const plan = (text: string) => planAnswer(freshReactionState(), text, 0)
    expect(plan(`谢谢你等我。这次没有成功。${detail}`).map(step => step.kind)).toEqual(['bubble', 'speech'])
    expect(plan(`这次没有成功。${detail}谢谢你等我。`).map(step => step.kind)).toEqual(['bubble', 'speech'])
    const mixed = plan(`这次没有成功。${detail}不过备份搞定了，这下你可以先去休息了。别太累了。`)
    expect(mixed.flatMap(step => step.kind === 'expression' ? [step.name] : [])).toEqual(['smile', 'worried'])
  })

  it('changes the face in the middle of a long answer, at most two times', () => {
    const text = '文件已经整理好了，这一次搞定了。后面那一步却失败了，只好晚一点再试一次。不过让我想想还有什么别的办法可以用。最后提醒你注意身体，早点休息。'
    const steps = planAnswer(freshReactionState(), text, 0)
    const faces = steps.flatMap(step => (step.kind === 'expression' ? [step] : []))
    expect(faces).toHaveLength(3)
    expect(faces[0]!.afterMs).toBeUndefined()
    expect(faces.slice(1).map(step => step.name)).toEqual(['sad', 'thinking'])
    expect(faces[1]!.afterMs).toBeGreaterThanOrEqual(2500)
    expect(faces[2]!.afterMs! - faces[1]!.afterMs!).toBeGreaterThanOrEqual(2500)
  })

  it('waits for you after a question', () => {
    const steps = planAnswer(freshReactionState(), '要现在开始吗？', 0)
    const speech = steps.find(step => step.kind === 'speech')!
    expect(steps.at(-1)).toEqual({ kind: 'trigger', name: 'waiting', afterMs: (speech as { durationMs: number }).durationMs })
    expect(planAnswer(freshReactionState(), '现在开始。', 0).map(step => step.kind)).not.toContain('trigger')
  })
})

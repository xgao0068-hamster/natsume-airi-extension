import { describe, expect, it } from 'vitest'

import { chooseExpression, expressionKeyOfFile } from './expressions'

/** The expression list of the front direction: Chinese names, English keys in the file names. */
const front = [
  { name: '微笑', file: 'natsume_front.smile.exp3.json' },
  { name: '悲伤', file: 'natsume_front.sad.exp3.json' },
  { name: '生气', file: 'natsume_front.angry.exp3.json' },
  { name: '惊讶', file: 'natsume_front.surprised.exp3.json' },
  { name: '害羞', file: 'natsume_front.shy.exp3.json' },
  { name: '困倦', file: 'natsume_front.sleepy.exp3.json' },
]

/** A side direction has no sleepy face. */
const side = front.filter(reference => !reference.file.includes('sleepy'))

describe('expressionKeyOfFile', () => {
  it('reads the key between the model name and the extension', () => {
    expect(expressionKeyOfFile('natsume_front.smile.exp3.json')).toBe('smile')
    expect(expressionKeyOfFile('01_left_34/natsume_l34.Surprised.exp3.json')).toBe('surprised')
  })

  it('gives nothing for a file without a key', () => {
    expect(expressionKeyOfFile('smile.exp3.json')).toBeUndefined()
    expect(expressionKeyOfFile('natsume_front.motion3.json')).toBeUndefined()
  })
})

describe('chooseExpression', () => {
  it.each(['smile', 'sad', 'angry', 'surprised', 'shy', 'sleepy'])('finds %s by the key of the file', (key) => {
    const choice = chooseExpression(front, key)

    expect(choice.kind).toBe('index')
    if (choice.kind === 'index')
      expect(front[choice.index]?.file).toContain(`.${key}.`)
  })

  it('matches a name in any letter case and with spaces around it', () => {
    expect(chooseExpression(front, '  Smile ')).toEqual({ kind: 'index', index: 0 })
  })

  it('falls back to the name of the entry', () => {
    expect(chooseExpression(front, '害羞')).toEqual({ kind: 'index', index: 4 })
  })

  it('accepts the names that other parts of the desktop use', () => {
    expect(chooseExpression(front, 'happy')).toEqual({ kind: 'index', index: 0 })
    expect(chooseExpression(front, 'surprise')).toEqual({ kind: 'index', index: 3 })
    expect(chooseExpression(front, 'tired')).toEqual({ kind: 'index', index: 5 })
  })

  it('reads the neutral names as a return to the plain face', () => {
    for (const name of ['neutral', 'default', 'none', 'normal', 'reset', '', '  '])
      expect(chooseExpression(front, name)).toEqual({ kind: 'neutral' })
  })

  it('reports an expression that the direction does not have', () => {
    expect(chooseExpression(side, 'sleepy')).toEqual({ kind: 'missing' })
    expect(chooseExpression(front, 'dance')).toEqual({ kind: 'missing' })
    expect(chooseExpression([], 'smile')).toEqual({ kind: 'missing' })
  })
})

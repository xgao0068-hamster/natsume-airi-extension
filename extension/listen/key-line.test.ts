import { describe, expect, it } from 'vitest'

import { parseKeyLine } from '../watch/observers/keys'
import { parseTalkLine, TALK_ON } from './key-line'
import { nativeSource } from './native-source'

const source = nativeSource('../../watch/keys.swift')

describe('the right ⌥ lines of natsume-keys', () => {
  it('reads down, up, other, and the permission', () => {
    for (const talk of ['down', 'up', 'other'] as const)
      expect(parseTalkLine(`{"talk":"${talk}"}`)).toEqual({ talk })
    expect(parseTalkLine('{"permission":false}')).toEqual({ permission: false })
    expect(parseTalkLine('{"talk":"a"}')).toBeUndefined()
    expect(parseTalkLine('{"key":"s"}')).toBeUndefined()
  })

  it('is not read by the gestures of the four keys', () => {
    expect(parseKeyLine('{"talk":"down"}')).toBeUndefined()
  })

  // These read the source: the program itself runs on a Mac only.
  it('sends them only when asked, with one listener, and never says which key', () => {
    expect(source).toContain(`case "${TALK_ON}":`)
    expect(source).toContain('if talking { modifiers(event) }')
    expect(source).toContain('if talking && type == .keyDown')
    expect(source.match(/CGEvent\.tapCreate\(/g)).toHaveLength(1)
    expect([...source.matchAll(/emit\(\["talk": "([a-z]+)"\]\)/g)].map(match => match[1])).toEqual(expect.arrayContaining(['down', 'up', 'other']))
    expect(source.match(/emit\(\["talk": [^\]]*\]\)/g)!.every(call => /"(?:down|up|other)"/.test(call))).toBe(true)
  })
})

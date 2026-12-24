/**
 * The voice of the extension is a port of the Lua one. These tests read the Lua source, so a change on one
 * side only fails here.
 */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import * as appOpen from '../body/app-open'
import { LINES, PATTERNS } from './ja'
import { FISH_VOICE, SOVITS_VOICE } from './synth'
import { SIMPLIFIED_CHARS } from './text'

const natsume = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'hammerspoon', 'plugins', 'natsume')
const lua = (name: string) => readFile(join(natsume, name), 'utf8')

describe('the line tables', () => {
  it('are those of ja.lua', async () => {
    const source = await lua('ja.lua')
    const lines = /J\.lines = \{\n([\s\S]*?)\n\}/.exec(source)![1]!
    expect(Object.fromEntries([...lines.matchAll(/\["(.+?)"\] = "(.+?)",/g)].map(match => [match[1], match[2]]))).toEqual(LINES)
    const patterns = /J\.patterns = \{\n([\s\S]*?)\n\}/.exec(source)![1]!
    const rows = patterns.split('\n').map(row => [...row.matchAll(/"(.+?)"/g)].map(match => match[1]))
    expect(rows).toEqual(PATTERNS.map(row => [...row]))
  })
})

describe('the voice', () => {
  it('has the values of voice.lua, so the cache names are the same', async () => {
    const source = await lua('voice.lua')
    const value = (name: string) => new RegExp(`\\b${name} = "?([^",\\n]+)"?`).exec(source)?.[1]
    for (const [name, expected] of [['url', FISH_VOICE.url], ['model', FISH_VOICE.model], ['voice', FISH_VOICE.voice], ['latency', FISH_VOICE.latency]] as const)
      expect(value(name), name).toBe(expected)
    expect(source).toContain(`temperature = ${FISH_VOICE.temperature}, top_p = ${FISH_VOICE.topP},`)
    expect(Number(value('pause'))).toBe(FISH_VOICE.pauseMs / 1000)
    expect(Number(value('port'))).toBe(SOVITS_VOICE.port)
    for (const name of ['textLang', 'ref', 'prompt', 'promptLang', 'gpt', 'vits'] as const)
      expect(value(name), name).toBe(SOVITS_VOICE[name])
    expect(/SIMPLIFIED_CHARS = \[\[\n([\s\S]*?)\]\]/.exec(source)![1]!.replace(/\s/g, '')).toBe(SIMPLIFIED_CHARS)
  })
})

describe('the rule of an opened application', () => {
  it('has the times and the skipped applications of raycast-open.lua', async () => {
    const source = await lua('raycast-open.lua')
    const number = (name: string) => Number(new RegExp(`R\\.${name} = ([0-9.]+)`).exec(source)?.[1])
    expect(number('RECENT')).toBe(appOpen.RECENT)
    expect(number('DEDUPE')).toBe(appOpen.DEDUPE)
    expect(number('ARM')).toBe(appOpen.ARM)
    expect(number('LATE')).toBe(appOpen.LATE)
    expect(number('MAX_OPEN')).toBe(appOpen.MAX_OPEN)
    const skipped = [...(/R\.SKIP = \{(.*)\}/.exec(source)![1]!).matchAll(/"(.+?)"/g)].map(match => match[1])
    expect([appOpen.RAYCAST, ...skipped]).toEqual([...appOpen.SKIPPED])
  })
})

/** This logic is a port of the Lua one, and both run for a while. A change on one side only fails here. */
import { describe, expect, it } from 'vitest'

import { DEFAULT_LISTEN_CONFIG } from './config'
import { SYSTEM_PROMPT, TOOLS } from './deepseek'
import { luaFile } from './test-support'
import { isRecord } from './text'
import { NOTE } from './vocabulary'

function between(source: string, from: string, to: string): string {
  return source.slice(source.indexOf(from) + from.length, source.indexOf(to))
}

function strings(source: string): string[] {
  return [...source.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(match => match[1]!.replaceAll('\\"', '"'))
}

function descriptions(value: unknown): string[] {
  if (Array.isArray(value))
    return value.flatMap(descriptions)
  if (!isRecord(value))
    return []
  return Object.entries(value).flatMap(([key, item]) => key === 'description' && typeof item === 'string' ? [item] : descriptions(item))
}

describe('the port of natsume-listen', () => {
  it('asks DeepSeek with the words of deepseek.lua', () => {
    const source = luaFile('deepseek.lua')
    expect(strings(between(source, 'local SYSTEM = ', 'local TOOLS')).join('')).toBe(SYSTEM_PROMPT)
    const tools = between(source, 'local TOOLS = ', 'local WEEK')
    expect([...tools.matchAll(/\bname = "(\w+)"/g)].map(match => match[1])).toEqual(TOOLS.map(tool => tool.function.name))
    expect([...tools.matchAll(/description = "(.*?)"/g)].map(match => match[1])).toEqual(descriptions(TOOLS))
  })

  it('has the defaults of listen.lua', () => {
    const config = between(luaFile('listen.lua'), 'L.config = {', 'voiceprint = ')
    const number = (name: string) => Number(new RegExp(`\\b${name} = ([0-9.]+)`).exec(config)?.[1])
    for (const name of ['preview', 'turnMax', 'shortcutFuzz', 'wakeFuzz'] as const)
      expect(number(name), name).toBe(DEFAULT_LISTEN_CONFIG[name])
    const { url, model, timeout } = DEFAULT_LISTEN_CONFIG.deepseek
    expect(config).toContain(`deepseek = { url = "${url}", model = "${model}", timeout = ${timeout} }`)
  })

  it('writes the note of vocab.lua into the file', () => {
    expect(strings(between(luaFile('vocab.lua'), 'local NOTE = ', 'local function rebuild')).join('')).toBe(NOTE)
  })
})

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

/** What the extension leaves out of `deepseek.lua` on purpose: Hammerspoon has a launcher, the extension does not. */
const DROPPED_TOOLS = ['web_search', 'quit_app']
const REWORDED: readonly [string, string][] = [
  ['名字像列表里哪个应用就挑哪个，写成列表里的真实名字——执行前用户会先确认，', '打开应用时猜最可能的应用名——执行前会先给用户看一眼（可以按 Esc 取消），'],
  ['本事（闹钟、天气这类），', '本事，'],
  ['；只要到点叫一下、没说事情的用 skill_set_alarm', ''],
]
const reword = (text: string): string => REWORDED.reduce((out, [lua, ours]) => out.replace(lua, ours), text)

describe('the port of natsume-listen', () => {
  it('asks DeepSeek with the words of deepseek.lua, less what cannot be done here', () => {
    const source = luaFile('deepseek.lua')
    expect(reword(strings(between(source, 'local SYSTEM = ', 'local TOOLS')).join(''))).toBe(SYSTEM_PROMPT)
    // The tools that are left out go with their whole entry: from its `{ type = "function"` to the next one.
    const tools = between(source, 'local TOOLS = ', 'local WEEK')
      .split('{ type = "function"')
      .filter(entry => !DROPPED_TOOLS.some(name => entry.includes(`name = "${name}"`)))
      .join('{ type = "function"')
    expect([...tools.matchAll(/\bname = "(\w+)"/g)].map(match => match[1])).toEqual(TOOLS.map(tool => tool.function.name))
    expect([...tools.matchAll(/description = "(.*?)"/g)].map(match => reword(match[1]!))).toEqual(descriptions(TOOLS))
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

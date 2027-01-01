/**
 * The merge against `merge_settings.py` on the same examples: the same text and the same items in conflict.
 * The driver runs as the old update did, with the value of the other side for a conflict.
 */
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createGit, textMerge } from './git'
import { getAt, mergeText, mergeValue, setAt } from './merge'
import type { Conflict } from './merge'

const run = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const driver = join(root, 'extension', 'legacy-fixtures', 'plugins', 'natsume-settings', 'merge_settings.py')

let folder: string
beforeAll(async () => {
  folder = await mkdtemp(join(tmpdir(), 'natsume-parity-'))
})
afterAll(async () => {
  await rm(folder, { recursive: true, force: true })
})

const environment = (): Record<string, string> => ({ PATH: process.env.PATH ?? '', HOME: folder, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' })

interface Example {
  title: string
  name: string
  base: string
  mine: string
  theirs: string
}

const example = (title: string, base: unknown, mine: unknown, theirs: unknown, name = 'voice-vocabulary.json'): Example => {
  const text = (value: unknown): string => typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`
  return { title, name, base: text(base), mine: text(mine), theirs: text(theirs) }
}

const layout = '{\n  "apps": {"Example Editor": ["editor"], "Example Notes": ["notes"]},\n\n\n  "words": ["one"]\n}\n'
const lines = '{\n  "description": "x",\n  "listen.wakeEnd": 2,\n  "listen.asr": "soniox"\n}\n'
const open = '{\n  "a": 1,\n\n  "b": 1\n'

const EXAMPLES: Example[] = [
  example('different keys of an object', { apps: { one: ['a'] }, words: ['x'] }, { apps: { one: ['a'], two: ['b'] }, words: ['x'] }, { apps: { one: ['a'] }, words: ['x', 'y'] }),
  example('the same change on both sides', { a: 1 }, { a: 2 }, { a: 2 }),
  example('one key changed on both sides', { apps: { one: ['a'] } }, { apps: { one: ['b'] } }, { apps: { one: ['c'] } }),
  example('a removal against a change', { a: 1, b: 1 }, { b: 1 }, { a: 2, b: 1 }),
  example('a removal against no change', { a: 1, b: 1 }, { b: 1 }, { a: 1, b: 2 }),
  example('a conflict beside changes that merge', { a: 1, b: 1, c: 1 }, { a: 2, b: 1, c: 3 }, { a: 5, b: 9, c: 1 }),
  example('both added the file, with different keys', '', { a: 1 }, { b: [{ deep: true }, { deep: false }] }),
  example('arrays are whole', { list: [1, 2] }, { list: [1, 2, 3] }, { list: [0, 1, 2] }),
  example('a clean merge of lines keeps the layout', layout, layout.replace('"editor"', '"editor", "code"'), layout.replace('["one"]', '["one", "two"]')),
  example('settings.json is written one key on a line', lines, lines.replace('2', '1'), lines.replace('"soniox"', '"whisper"'), 'settings.json'),
  example('settings.json with a conflict', lines, lines.replace('2', '1'), lines.replace('2', '3').replace('"soniox"', '"whisper"'), 'settings.json'),
  example('the old key of the description', { '说明': 'x', 'a.b': 1 }, { '说明': 'x', 'a.b': 2 }, { 'description': 'x', 'a.b': 1, 'c.d': { e: 'f' } }, 'settings.json'), // rename:keep-legacy
  example('a map inside settings.json', { 'desktop.appModes': { 'com.example.a': 'quiet' } }, { 'desktop.appModes': { 'com.example.a': 'more' } }, { 'desktop.appModes': { 'com.example.a': 'quiet', 'com.example.b': 'quiet' } }, 'settings.json'),
  example('not JSON, but the lines merge', open, open.replace('"a": 1', '"a": 2'), open.replace('"b": 1', '"b": 2')),
  example('not JSON, and the lines do not merge', open, open.replace('"a": 1', '"a": 2'), open.replace('"a": 1', '"a": 3')),
]

async function python(input: Example): Promise<{ text: string, conflicts: unknown[][] }> {
  const dir = await mkdtemp(join(folder, 'case-'))
  const [base, mine, theirs, report] = ['O', 'A', 'B', 'report'].map(name => join(dir, name)) as [string, string, string, string]
  await writeFile(base, input.base)
  await writeFile(mine, input.mine)
  await writeFile(theirs, input.theirs)
  await run('python3', ['-I', driver, base, mine, theirs, input.name], { env: { ...environment(), ZHIMO_PREFS_REPORT: report, ZHIMO_PREFS_PREFER: 'theirs' } })
  const found = await readFile(report, 'utf8').catch(() => '')
  return {
    text: await readFile(mine, 'utf8'),
    conflicts: found.split('\n').filter(Boolean).map((line) => {
      const [, key, ours, other] = line.split('\t') as [string, string, string, string]
      return [key, JSON.parse(ours), JSON.parse(other)]
    }),
  }
}

const asReport = (conflicts: Conflict[]): unknown[][] => conflicts.map(item => [item.path.join(' › ') || '（整个文件）', item.mine ?? null, item.theirs ?? null])

// Each example starts python and git, which takes long while the whole suite runs.
describe('the merge of one file', { timeout: 30_000 }, () => {
  it.each(EXAMPLES)('as merge_settings.py: $title', async (input) => {
    const expected = await python(input)
    const merged = await mergeText(input.name, input.base, input.mine, input.theirs, textMerge(createGit(folder, environment())))
    expect(merged.text).toBe(expected.text)
    expect(asReport(merged.conflicts)).toEqual(expected.conflicts)
  })

  it('keeps a key with the name of a property of every object', () => {
    const conflicts: Conflict[] = []
    const merged = mergeValue({}, JSON.parse('{"__proto__": 1}'), JSON.parse('{"constructor": 2}'), [], conflicts) as object
    expect(Object.keys(merged).sort()).toEqual(['__proto__', 'constructor'])
    expect(conflicts).toEqual([])
  })

  it('reads and writes one item of a value', () => {
    const value = { a: { b: 1 }, c: 2 }
    expect(getAt(value, ['a', 'b'])).toBe(1)
    expect(getAt(value, ['c', 'b'])).toBeUndefined()
    expect(setAt(value, ['a', 'b'], 3)).toEqual({ a: { b: 3 }, c: 2 })
    expect(setAt(value, ['a', 'b'], undefined)).toEqual({ a: {}, c: 2 })
    expect(setAt(value, ['d', 'e'], undefined)).toEqual(value)
    expect(setAt(value, ['d', 'e'], 4)).toEqual({ a: { b: 1 }, c: 2, d: { e: 4 } })
    expect(value).toEqual({ a: { b: 1 }, c: 2 })
  })
})

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { MAX_CARD_MS } from '../shared/choices'
import { deskFlagEntries, senderEventNames } from '../shared/desk'
import { LIMITS } from '../shared/limits'
import type { DeskEvent, VoiceEvent } from '../shared/messages'
import { CONTROL_EVENTS, controlChannel } from '../shared/messages'
import { ACT_NAMES, resolveFaceName } from '../shared/performances'
import { resolveBodyOwner } from './body-owner'

/**
 * The Hammerspoon adapter (`hammerspoon/plugins/natsume`) is Lua. These tests keep the extension in line with
 * it. They read frozen copies in `extension/legacy-fixtures`, taken at the tag `hammerspoon-last`: the fixture
 * files are what the Lua specs checked the adapter against.
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'legacy-fixtures')
const fixtures = join(root, 'test', 'fixtures')

async function readJson<T>(name: string): Promise<T> {
  return JSON.parse(await readFile(join(fixtures, name), 'utf8')) as T
}

interface OwnerCase { label: string, hex: string, owner: 'extension' | 'hammerspoon' }
interface LineCase { label: string, command: unknown, line: string, message: unknown }

describe('the "who is the body" file, as the adapter and the extension read it', () => {
  it('opens the window exactly when the adapter gives the body up', async () => {
    const cases = await readJson<OwnerCase[]>('body-owner-cases.json')
    expect(cases.length).toBeGreaterThanOrEqual(20)
    for (const { label, hex, owner } of cases) {
      // The same decoding as `readFile(path, 'utf8')`.
      const text = Buffer.from(hex, 'hex').toString('utf8')
      const decision = await resolveBodyOwner('/home/user/body-owner', async () => text)
      expect(decision.openWindow, label).toBe(owner === 'extension')
    }
  })

  it('has at least one case of each result, so a one-sided table cannot pass', async () => {
    const owners = new Set((await readJson<OwnerCase[]>('body-owner-cases.json')).map(item => item.owner))
    expect([...owners].sort()).toEqual(['extension', 'hammerspoon'])
  })
})

describe('the lines that the adapter writes to the control socket', () => {
  it('are accepted by the control channel, with the message that the fixture says', async () => {
    const { lines } = await readJson<{ lines: LineCase[] }>('control-lines.json')
    const types = new Set<string>()
    for (const { label, line, message } of lines) {
      const result = controlChannel.parse(line)
      expect(result.ok, label).toBe(true)
      expect(JSON.parse(line), label).toEqual(message)
      if (result.ok)
        types.add(result.value.type)
    }
    // Every command that the adapter can send is in the fixture.
    expect([...types].sort()).toEqual(['act', 'app-open-hold', 'choices', 'choices-close', 'desk', 'desk-config', 'desk-event', 'desk-facts', 'desk-keep', 'desk-menu', 'desk-reminded', 'desk-spent', 'events-auth', 'hide', 'home', 'line', 'listen-files', 'moved', 'open-settings', 'quiet', 'react', 'say', 'setting-set', 'settings-file', 'show', 'size', 'speak', 'subscribe', 'voice-config', 'voice-gate', 'voice-hold', 'voice-stop'])
  })

  it('carry no field of a window title, a clipboard text, or an app name', async () => {
    const { lines } = await readJson<{ lines: LineCase[] }>('control-lines.json')
    const allowed = new Set(['v', 'type', 'scale', 'text', 'name', 'on', 'reason', 'durationMs', 'id', 'japanese', 'engine', 'vary', 'timeoutS', 'sovitsRoot', 'muted', 'listening', 'meeting', 'focus', 'game', 'wechat', 'wechatNight', 'studying', 'appQuiet', 'appMore', 'busy', 'chatOpen', 'config', 'kind', 'events', 'freshBed', 'tally', 'wechatChat', 'micSelf', 'stuck', 'minutes', 'cursor', 'study', 'use', 'missed', 'bed', 'items', 'ttlMs', 'entries', 'entity', 'shown', 'tip', 'icon'])
    // Only the commands about files carry their places, and only `setting-set` carries values of settings.
    const own: Record<string, readonly string[]> = { 'settings-file': ['path', 'read'], 'setting-set': ['values', 'remove'], 'listen-files': ['vocabulary', 'private'] }
    for (const { label, line } of lines) {
      const command = JSON.parse(line) as { type: string }
      for (const key of Object.keys(command))
        expect(allowed.has(key) || Boolean(own[command.type]?.includes(key)), `${label}: ${key}`).toBe(true)
    }
  })

  it('asks `act` only for names on the list, and `react` for an older extension only with faces', async () => {
    const source = await readFile(join(root, 'plugins', 'natsume', 'thin-shell.lua'), 'utf8')
    const values = (table: string): string[] => {
      const body = new RegExp(`S\\.${table} = \\{([^}]*)\\}`).exec(source)?.[1] ?? ''
      return [...body.matchAll(/=\s*"([^"]+)"/g)].map(match => match[1]!)
    }
    for (const table of ['ACTS', 'FEEDBACKS', 'IDLE_FEEDBACKS', 'FACES', 'GESTURES', 'TURNS']) {
      expect(values(table).length, table).toBeGreaterThan(0)
      for (const name of values(table))
        expect(ACT_NAMES, `${table} ${name}`).toContain(name)
    }
    for (const face of values('EXPRESSIONS'))
      expect(resolveFaceName(face), face).toBeDefined()
  })

  it('uses the limits of the extension', async () => {
    const source = await readFile(join(root, 'plugins', 'natsume', 'control.lua'), 'utf8')
    const number = (name: string) => Number(new RegExp(`C\\.${name} = ([^\\n]+)`).exec(source)?.[1]?.replace(/\s*--.*$/, '').replace('16 * 1024', '16384'))
    expect(number('TEXT_UNITS')).toBe(LIMITS.textChars)
    expect(number('NAME_UNITS')).toBe(LIMITS.nameChars)
    expect(number('LINE_BYTES')).toBe(LIMITS.controlLineBytes)
    expect(number('MAX_CARD_MS')).toBe(MAX_CARD_MS)
    expect(number('MIN_SCALE')).toBe(0.1)
    expect(number('MAX_SCALE')).toBe(4)
    // The commands on their way, the connection that listens, the probe, and as much again to spare.
    expect(LIMITS.controlConnections).toBeGreaterThanOrEqual(2 * (number('MAX_OPEN') + 2))
  })

  it('knows the same event words as the extension', async () => {
    const source = await readFile(join(root, 'plugins', 'natsume', 'control.lua'), 'utf8')
    const body = /C\.EVENTS = \{([^}]*)\}/.exec(source)?.[1] ?? ''
    expect([...body.matchAll(/(\w+) = true/g)].map(match => match[1])).toEqual([...CONTROL_EVENTS])
  })

  it('knows the same voice event words as the extension', async () => {
    const source = await readFile(join(root, 'plugins', 'natsume', 'control.lua'), 'utf8')
    const body = /C\.VOICE_EVENTS = \{([^}]*)\}/.exec(source)?.[1] ?? ''
    expect([...body.matchAll(/(\w+) = true/g)].map(match => match[1])).toEqual(['speaking', 'spoke', 'silent'])
    // The client reads an event word as letters only.
    for (const event of [{ event: 'speaking', id: 1, ms: 5 }, { event: 'spoke', id: 1 }, { event: 'silent', id: 1 }] satisfies VoiceEvent[])
      expect(event.event).toMatch(/^[a-z]+$/)
  })

  it('knows the same flags and words of the watchers as the extension', async () => {
    const source = await readFile(join(root, 'plugins', 'natsume', 'control.lua'), 'utf8')
    const table = (name: string) => new RegExp(`C\\.${name} = \\{([^}]*)\\}`).exec(source)?.[1] ?? ''
    // `micSelf` and `stuck` are not in the list: each is sent only to an extension that has its watcher.
    expect([...table('DESK_FLAGS').matchAll(/"(\w+)"/g)].map(match => match[1])).toEqual(Object.keys(deskFlagEntries).filter(key => key !== 'micSelf' && key !== 'stuck'))
    expect(source).toContain('"micSelf"')
    expect(source).toContain('"stuck"')
    expect([...table('DESK_EVENTS').matchAll(/(\w+) = true/g)].map(match => match[1])).toEqual(['said', 'mark', 'ask', 'nag', 'state', 'pick', 'reminded', 'notify', 'choice', 'cursor', 'study', 'use', 'request'])
    expect([...table('DESK_EVENT_NAMES').matchAll(/(?:\["([\w-]+)"\]|(\w+)) = true/g)].map(match => match[1] ?? match[2])).toEqual([...senderEventNames])
    // The client reads an event word as letters only.
    const events = [{ event: 'said', kind: 'meal' }, { event: 'mark', key: 'greetDay', value: '2026-11-02' }, { event: 'ask', id: 1, what: 'greet' }, { event: 'nag', sit: true, meal: false }, { event: 'state', meeting: true, focus: false }, { event: 'pick', id: 'hide' }, { event: 'reminded', h: '2b0dee9d', t: 1 }, { event: 'notify', title: '到点了', body: '交报告' }, { event: 'choice', id: 1, pick: 'done' }] satisfies DeskEvent[]
    for (const event of events)
      expect(event.event).toMatch(/^[a-z]+$/)
  })

  it('offers only the reasons of the quiet command that the extension knows', async () => {
    const source = await readFile(join(root, 'plugins', 'natsume', 'control.lua'), 'utf8')
    const body = /C\.REASONS = \{([^}]*)\}/.exec(source)?.[1] ?? ''
    const reasons = [...body.matchAll(/(\w+) = true/g)].map(match => match[1])
    expect(reasons.length).toBeGreaterThan(0)
    for (const reason of reasons)
      expect(controlChannel.parse({ v: 1, type: 'quiet', on: true, reason }).ok, reason).toBe(true)
    expect(controlChannel.parse({ v: 1, type: 'quiet', on: true, reason: 'other' }).ok).toBe(false)
  })
})

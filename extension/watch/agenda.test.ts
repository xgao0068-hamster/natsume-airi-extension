import type { AgendaSnapshot, HelperResult, OpenHelperOptions } from './agenda'
import type { Socket } from 'node:net'

import { mkdtemp, rm, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createHelper, joinLink, openHelper, parseAnswer, parseEvents, parseReminders, parseSnapshot, RETRY_SECONDS, STEADY_SECONDS, watchHelper } from './agenda'
import { at, FakeTime } from './test-support'

describe('what the helper answers', () => {
  it('is read, and anything else is no answer', () => {
    expect(parseAnswer('{"ok":true,"items":[]}')).toEqual({ ok: true, data: { ok: true, items: [] } })
    expect(parseAnswer('{"ok":false,"error":"denied","detail":"restricted"}')).toEqual({ ok: false, error: 'denied', detail: 'restricted' })
    for (const text of ['', '{', '[]', '{"items":[]}'])
      expect(parseAnswer(text), text).toBeUndefined()
  })

  it('keeps only the entries that can be used', () => {
    expect(parseReminders({ items: [{ id: 'A', title: '交报告', due: 5, list: 'x' }, { title: 'no id' }, null] }))
      .toEqual([{ id: 'A', title: '交报告', due: 5 }])
    expect(parseEvents({ items: [{ id: 'e', start: 5, end: 9, title: '组会', loc: 'x' }, { id: 'no start' }] }))
      .toEqual([{ id: 'e', start: 5, end: 9, title: '组会', loc: 'x' }])
    expect(parseReminders({})).toEqual([])
  })
})

describe('the link that "join" may open', () => {
  it('is one of a meeting service, over http or https', () => {
    for (const link of ['https://zoom.us/j/1', 'http://us02web.zoom.us/j/1', 'HTTPS://Teams.Microsoft.com:443/l/x', 'https://meet.google.com/a-b', 'https://meeting.tencent.com/dm/x'])
      expect(joinLink(link), link).toBe(link)
  })

  it('is no other one', () => {
    for (const link of [
      'https://example.com/zoom.us',
      'https://zoom.us.example.com/',
      'https://notzoom.us/',
      'https://zoom.us@example.com/',
      'https://user@zoom.us/',
      'zoommtg://zoom.us/join',
      'https:///j/1',
      'https://zoom.us/j/1 x',
      'https://zoom.us/\n',
      'https://zoom%2eus/',
      `https://zoom.us/${'a'.repeat(2048)}`,
      42,
      undefined,
    ])
      expect(joinLink(link), String(link)).toBeUndefined()
  })
})

describe('a list of the helper', () => {
  it('keeps a list only of data that may be read', () => {
    const data = { access: { events: 'full', reminders: 'denied' }, events: [{ id: 'e', start: 5, end: 9 }], reminders: [{ id: 'A' }] }
    expect(parseSnapshot(data)).toEqual({ access: { events: 'full', reminders: 'denied' }, events: [{ id: 'e', start: 5, end: 9 }], whole: true })
    expect(parseSnapshot({})).toEqual({ access: { events: 'unknown', reminders: 'unknown' } })
  })

  it('says when not every event could be read', () => {
    for (const events of [[{ id: 'bad' }], [{ id: 'e', start: 5 }], [{ id: 'e', start: 5, end: 4 }], [{ id: 'e', start: 5, end: 9, allDay: 1 }]])
      expect(parseSnapshot({ access: { events: 'full' }, events }).whole, JSON.stringify(events)).toBe(false)
  })
})

describe('the connection to one helper', () => {
  let folder = ''
  const clients: Socket[] = []
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'ev-'))
  })
  afterEach(async () => {
    clients.splice(0).forEach(client => client.destroy())
    await rm(folder, { recursive: true, force: true })
  })

  /** The helper, as `open` would start it: it connects back and keeps what it is told. */
  function application(options: Partial<OpenHelperOptions> = {}) {
    const got: Array<{ id: number, args: string[] }> = []
    const app = { path: '', token: '', mode: 0, ended: false, socket: undefined as Socket | undefined, got }
    const dial = (token: string): Socket => {
      const socket = connect(app.path)
      clients.push(socket)
      let text = ''
      socket.setEncoding('utf8')
      socket.on('error', () => {})
      socket.on('data', (chunk) => {
        text += String(chunk)
        const lines = text.split('\n')
        text = lines.pop()!
        got.push(...lines.map(line => JSON.parse(line)))
      })
      socket.on('close', () => app.ended = true)
      socket.write(`${JSON.stringify({ type: 'hello', token })}\n`)
      return socket
    }
    let started = (): void => {}
    const launched = new Promise<void>(resolve => started = resolve)
    const launch = (_application: string, args: string[]): void => {
      app.path = args[1]!
      app.token = args[3]!
      void stat(app.path).then((facts) => {
        app.mode = facts.mode & 0o777
        started()
      })
    }
    const open = { application: 'natsume-events.app', folder, launch, ...options }
    return { app, dial, launched, open, say: (value: unknown) => app.socket!.write(`${JSON.stringify(value)}\n`) }
  }

  it('is a socket of this user only, that takes the commands and gives the lists and the replies', async () => {
    const lists: unknown[] = []
    const t = application({ snapshot: data => lists.push(data) })
    const link = openHelper(t.open)
    // Sent before the helper is there.
    const result = link.run(['auth'], 5000)
    await t.launched
    expect(t.app.mode).toBe(0o600)
    t.app.socket = t.dial(t.app.token)
    await vi.waitFor(() => expect(t.app.got).toEqual([{ id: 1, args: ['auth'] }]))
    t.say({ type: 'snapshot', access: {} })
    t.say({ type: 'reply', id: 1, ok: true, events: 'full' })
    expect(await result).toMatchObject({ ok: true, data: { events: 'full' } })
    expect(lists).toEqual([{ type: 'snapshot', access: {} }])
    link.close()
    await vi.waitFor(() => expect(t.app.ended).toBe(true))
  })

  it('takes only who says the token, and nobody once the helper is there', async () => {
    const t = application()
    const link = openHelper(t.open)
    await t.launched
    t.dial('0'.repeat(32))
    await vi.waitFor(() => expect(t.app.ended).toBe(true))
    t.app.socket = t.dial(t.app.token)
    const result = link.run(['today'], 5000)
    await vi.waitFor(() => expect(t.app.got).toHaveLength(1))
    await expect(stat(t.app.path)).rejects.toThrow()
    t.say({ type: 'reply', id: 1, ok: false, error: 'denied', detail: 'write' })
    expect(await result).toEqual({ ok: false, error: 'denied', detail: 'write' })
    link.close()
  })

  it('tells once that the helper ended, and answers what waited', async () => {
    const closed = vi.fn()
    const t = application({ closed })
    const link = openHelper(t.open)
    await t.launched
    t.app.socket = t.dial(t.app.token)
    const result = link.run(['today'], 5000)
    await vi.waitFor(() => expect(t.app.got).toHaveLength(1))
    t.app.socket.end()
    expect(await result).toEqual({ ok: false, error: 'noresult' })
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
    expect(await link.run(['today'], 5000)).toEqual({ ok: false, error: 'launch' })
  })

  it('gives up a command that gets no reply', async () => {
    const t = application()
    const link = openHelper(t.open)
    expect(await link.run(['today'], 20)).toEqual({ ok: false, error: 'timeout' })
    link.close()
  })

  it('ends a helper that was started for one command', async () => {
    const t = application()
    const run = createHelper('natsume-events.app', () => openHelper(t.open))
    const result: Promise<HelperResult> = run(['add', '--title', 'x'], 5000)
    await t.launched
    t.app.socket = t.dial(t.app.token)
    await vi.waitFor(() => expect(t.app.got).toHaveLength(1))
    t.say({ type: 'reply', id: 1, ok: true })
    expect((await result).ok).toBe(true)
    await vi.waitFor(() => expect(t.app.ended).toBe(true))
  })
})

describe('the connection that stays', () => {
  function watched() {
    const time = new FakeTime(at(10))
    const started: Array<Required<Pick<OpenHelperOptions, 'snapshot' | 'closed'>>> = []
    const heard: Array<AgendaSnapshot | undefined> = []
    const close = vi.fn()
    const link = watchHelper((on) => {
      started.push(on)
      return { run: async () => ({ ok: true, data: {} }), close }
    }, time, snapshot => heard.push(snapshot))
    return { time, started, heard, close, link }
  }

  it('starts a helper again when it ended, and forgets the lists meanwhile', () => {
    const t = watched()
    t.started[0]!.snapshot({ access: { events: 'full' }, events: [] })
    t.time.advance(STEADY_SECONDS)
    t.started[0]!.closed()
    expect(t.heard.at(-1)).toBeUndefined()
    t.time.advance(1)
    expect(t.started).toHaveLength(2)
    t.started[1]!.snapshot({ access: { events: 'full' }, events: [] })
    expect(t.heard.map(snapshot => snapshot?.access.events)).toEqual(['full', undefined, 'full'])
  })

  it('tries once more at once, and then waits, when helpers end as soon as they start', () => {
    const t = watched()
    t.started[0]!.closed()
    t.time.advance(1)
    expect(t.started).toHaveLength(2)
    t.started[1]!.closed()
    t.time.advance(RETRY_SECONDS - 1)
    expect(t.started).toHaveLength(2)
    t.time.advance(1)
    expect(t.started).toHaveLength(3)
  })

  it('starts none after it was closed', () => {
    const t = watched()
    t.started[0]!.closed()
    t.link.close()
    t.time.advance(RETRY_SECONDS)
    expect(t.started).toHaveLength(1)
    expect(t.close).toHaveBeenCalled()
  })
})

import type { AskEvent, ControlCommand, StageStats } from '../shared'
import type { ControlSocket } from './control-socket'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { LIMITS } from '../shared'
import { openControlSocket, SOCKET_MODE } from './control-socket'
import { createGuard } from './guard'
import { FakeClock, MemoryLogger, talk } from './test-support'

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
})

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'natsume-sock-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'run', 'natsume.sock')
  const logger = new MemoryLogger()
  const commands: ControlCommand[] = []
  const open = async () => {
    const result = await openControlSocket({
      path,
      logger,
      guard: createGuard({ clock: new FakeClock(), logger }),
      onCommand: command => commands.push(command),
    })
    if (result.ok)
      cleanups.push(() => result.socket.close())
    return result
  }
  return { dir, path, logger, commands, open }
}

describe('control socket', () => {
  it('makes the socket file with mode 0600, in a folder of mode 0700', async () => {
    const f = await setup()
    const result = await f.open()
    expect(result.ok).toBe(true)
    const file = await stat(f.path)
    expect(file.isSocket()).toBe(true)
    expect(file.mode & 0o777).toBe(SOCKET_MODE)
    expect(SOCKET_MODE).toBe(0o600)
    expect((await stat(join(f.dir, 'run'))).mode & 0o777).toBe(0o700)
  })

  it('passes each command of the list, and answers ok', async () => {
    const f = await setup()
    await f.open()
    const lines = [
      { v: 1, type: 'show' },
      { v: 1, type: 'hide' },
      { v: 1, type: 'size', scale: 1.5 },
      { v: 1, type: 'home' },
      { v: 1, type: 'say', text: 'hello' },
      { v: 1, type: 'react', name: 'smile' },
      { v: 1, type: 'quiet', on: true, reason: 'meeting' },
    ]
    const replies = await talk(f.path, `${lines.map(line => JSON.stringify(line)).join('\n')}\n`, lines.length)
    expect(f.commands).toEqual(lines)
    expect(replies.map(reply => JSON.parse(reply))).toEqual(lines.map(() => ({ v: 1, ok: true })))
  })

  it('drops a command that is not on the list, with a line in the log and no call', async () => {
    const f = await setup()
    await f.open()
    const bad = [
      { v: 1, type: 'quit' },
      { v: 1, type: 'eval', code: '1+1' },
      { v: 1, type: 'show', extra: true },
      { v: 2, type: 'show' },
      { type: 'show' },
    ]
    const replies = await talk(f.path, `${bad.map(line => JSON.stringify(line)).join('\n')}\nnot json\n`, bad.length + 1)
    expect(f.commands).toEqual([])
    expect(replies.map(reply => JSON.parse(reply).ok)).toEqual([false, false, false, false, false, false])
    expect(f.logger.lines.filter(line => line.includes('control-line-rejected'))).toHaveLength(bad.length + 1)
  })

  it('drops a line over 16 KB with one log line, and still reads the next line', async () => {
    const f = await setup()
    await f.open()
    const huge = 'x'.repeat(LIMITS.controlLineBytes + 1)
    const replies = await talk(f.path, `${huge}\n${JSON.stringify({ v: 1, type: 'show' })}\n`, 2)
    expect(f.commands).toEqual([{ v: 1, type: 'show' }])
    expect(JSON.parse(replies[0] ?? '{}')).toEqual({ v: 1, ok: false, reason: 'too-large' })
    expect(JSON.parse(replies[1] ?? '{}')).toEqual({ v: 1, ok: true })
    const dropped = f.logger.lines.filter(line => line.includes('control-line-dropped'))
    expect(dropped).toEqual([`[natsume] control-line-dropped reason=too-large limitBytes=${LIMITS.controlLineBytes}`])
  })

  it('drops a long line that arrives in many pieces, without a newline for a long time', async () => {
    const f = await setup()
    await f.open()
    const socket = connect(f.path)
    await new Promise<void>(resolve => socket.on('connect', () => resolve()))
    for (let index = 0; index < 20; index += 1)
      socket.write('y'.repeat(4096))
    socket.write(`\n${JSON.stringify({ v: 1, type: 'hide' })}\n`)
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (f.commands.length > 0) {
          clearInterval(timer)
          resolve()
        }
      }, 10)
    })
    socket.destroy()
    expect(f.commands).toEqual([{ v: 1, type: 'hide' }])
    expect(f.logger.lines.filter(line => line.includes('control-line-dropped'))).toHaveLength(1)
  })

  it('never writes the text of a command into the log', async () => {
    const f = await setup()
    await f.open()
    const secret = 'PRIVATE-CHAT-TEXT'
    await talk(f.path, [
      JSON.stringify({ v: 1, type: 'say', text: secret }),
      JSON.stringify({ v: 1, type: 'say', text: secret, extra: secret }),
      JSON.stringify({ v: 1, type: 'say', text: secret.repeat(300) }),
      `${secret}`,
    ].join('\n') + '\n', 4)
    expect(f.commands).toHaveLength(1)
    expect(f.logger.text).not.toContain(secret)
  })

  it('removes an old socket file that nobody listens on, and starts', async () => {
    const f = await setup()
    // A file that is not a listening socket: a connect to it is refused.
    const first = await f.open()
    expect(first.ok).toBe(true)
    if (first.ok)
      await first.socket.close()
    await writeFile(f.path, '')
    const second = await f.open()
    expect(second.ok).toBe(true)
    expect((await stat(f.path)).isSocket()).toBe(true)
  })

  it('does not take the socket of a process that still listens', async () => {
    const f = await setup()
    const first = await f.open()
    expect(first.ok).toBe(true)
    const second = await f.open()
    expect(second).toEqual({ ok: false, reason: 'in-use' })
    const replies = await talk(f.path, `${JSON.stringify({ v: 1, type: 'show' })}\n`, 1)
    expect(JSON.parse(replies[0] ?? '{}')).toEqual({ v: 1, ok: true })
  })

  it('removes the socket file when it is closed', async () => {
    const f = await setup()
    const result = await f.open()
    expect(result.ok).toBe(true)
    await (result as { socket: ControlSocket }).socket.close()
    await expect(stat(f.path)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('takes many commands at once with the default limit', async () => {
    const f = await setup()
    await f.open()
    // Twice as many as Hammerspoon has on their way at once, all open before the first one writes.
    const sockets = await Promise.all(Array.from({ length: 16 }, () => new Promise<ReturnType<typeof connect>>((resolve) => {
      const socket = connect(f.path, () => resolve(socket))
    })))
    const replies = await Promise.all(sockets.map(socket => new Promise<string>((resolve) => {
      socket.once('data', chunk => resolve(String(chunk)))
      socket.once('close', () => resolve('null'))
      socket.on('error', () => {})
      socket.write(`${JSON.stringify({ v: 1, type: 'show' })}\n`)
    })))
    for (const socket of sockets)
      socket.destroy()
    expect(replies.map(reply => JSON.parse(reply))).toEqual(sockets.map(() => ({ v: 1, ok: true })))
    expect(f.commands).toHaveLength(16)
  })

  it('refuses a connection over the limit, says so, and does not run its line', async () => {
    const f = await setup()
    const result = await openControlSocket({
      path: f.path,
      logger: f.logger,
      guard: createGuard({ clock: new FakeClock(), logger: f.logger }),
      onCommand: command => f.commands.push(command),
      maxConnections: 1,
    })
    expect(result.ok).toBe(true)
    if (result.ok)
      cleanups.push(() => result.socket.close())
    const first = connect(f.path)
    await new Promise<void>(resolve => first.on('connect', () => resolve()))
    const second = connect(f.path)
    second.on('connect', () => second.write(`${JSON.stringify({ v: 1, type: 'show' })}\n`))
    let answer = ''
    second.on('data', (chunk) => {
      answer += String(chunk)
    })
    await new Promise<void>(resolve => second.on('close', () => resolve()))
    expect(JSON.parse(answer)).toEqual({ v: 1, ok: false, reason: 'too-many' })
    expect(f.commands).toEqual([])
    expect(f.logger.text).toContain('control-connection-refused reason=too-many')
    first.destroy()
  })
})

describe('the question for the process that draws her (PRO-1275)', () => {
  it('answers with its id, and says so when she has no page', async () => {
    const f = await setup()
    let pid: number | undefined = 4321
    const result = await openControlSocket({
      path: f.path,
      logger: f.logger,
      guard: createGuard({ clock: new FakeClock(), logger: f.logger }),
      onCommand: command => f.commands.push(command),
      readStageProcess: () => pid,
    })
    if (result.ok)
      cleanups.push(() => result.socket.close())
    const ask = async () => JSON.parse((await talk(f.path, `${JSON.stringify({ v: 1, type: 'stage-process' })}\n`, 1))[0] ?? '{}')

    expect(await ask()).toEqual({ v: 1, ok: true, pid: 4321 })
    pid = undefined
    expect(await ask()).toEqual({ v: 1, ok: false, reason: 'not-ready' })
    expect(f.commands).toEqual([])
  })

  it('goes with the names of her background processes, with a page or without (PRO-1470)', async () => {
    const f = await setup()
    let pid: number | undefined = 4321
    const processes = [{ pid: 5, name: 'natsume-body' }]
    const result = await openControlSocket({
      path: f.path,
      logger: f.logger,
      guard: createGuard({ clock: new FakeClock(), logger: f.logger }),
      onCommand: command => f.commands.push(command),
      readStageProcess: () => pid,
      readProcesses: () => processes,
    })
    if (result.ok)
      cleanups.push(() => result.socket.close())
    const ask = async () => JSON.parse((await talk(f.path, `${JSON.stringify({ v: 1, type: 'stage-process' })}\n`, 1))[0] ?? '{}')

    expect(await ask()).toEqual({ v: 1, ok: true, pid: 4321, processes })
    pid = undefined
    expect(await ask()).toEqual({ v: 1, ok: false, reason: 'not-ready', processes })
  })
})

describe('the question for the account of the stage (PRO-1275)', () => {
  it('answers with the account when it comes, and says so when there is none', async () => {
    const f = await setup()
    const account = { seconds: 10, paces: [{ name: 'rest', ms: 10_000, frames: 300, entered: 0 }] } as unknown as StageStats
    let stats: StageStats | undefined = account
    const result = await openControlSocket({
      path: f.path,
      logger: f.logger,
      guard: createGuard({ clock: new FakeClock(), logger: f.logger }),
      onCommand: command => f.commands.push(command),
      readStageStats: async () => stats,
    })
    if (result.ok)
      cleanups.push(() => result.socket.close())
    const ask = async () => JSON.parse((await talk(f.path, `${JSON.stringify({ v: 1, type: 'stage-stats' })}\n`, 1))[0] ?? '{}')

    expect(await ask()).toEqual({ v: 1, ok: true, stats: account })
    stats = undefined
    expect(await ask()).toEqual({ v: 1, ok: false, reason: 'not-ready' })
    expect(f.commands).toEqual([])
  })
})

describe('the question for a picture of her window (PRO-1592)', () => {
  it('answers with the PNG, and says so when there is none', async () => {
    const f = await setup()
    let png: Uint8Array | undefined = new Uint8Array([137, 80, 78, 71])
    const result = await openControlSocket({
      path: f.path,
      logger: f.logger,
      guard: createGuard({ clock: new FakeClock(), logger: f.logger }),
      onCommand: command => f.commands.push(command),
      readSnapshot: async () => png,
    })
    if (result.ok)
      cleanups.push(() => result.socket.close())
    const ask = async () => JSON.parse((await talk(f.path, `${JSON.stringify({ v: 1, type: 'snapshot' })}\n`, 1))[0] ?? '{}')

    expect(await ask()).toEqual({ v: 1, ok: true, png: 'iVBORw==' })
    png = undefined
    expect(await ask()).toEqual({ v: 1, ok: false, reason: 'not-ready' })
    expect(f.commands).toEqual([])
  })
})

describe('control socket: a subscriber', () => {
  async function opened(idleMs?: number) {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-sub-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'natsume.sock')
    const logger = new MemoryLogger()
    const commands: ControlCommand[] = []
    let answer: unknown = true
    const result = await openControlSocket({
      path,
      logger,
      guard: createGuard({ clock: new FakeClock(), logger }),
      idleMs,
      onCommand: (command) => {
        commands.push(command)
        return answer
      },
    })
    if (!result.ok)
      throw new Error(result.reason)
    cleanups.push(() => result.socket.close())
    return { path, commands, socket: result.socket, answerWith: (value: unknown) => { answer = value } }
  }

  async function subscribe(path: string) {
    const client = connect(path)
    cleanups.push(async () => { client.destroy() })
    const state = { text: '', closed: false }
    client.on('data', (chunk) => { state.text += chunk.toString('utf8') })
    client.on('close', () => { state.closed = true })
    client.write('{"v":1,"type":"subscribe"}\n')
    await vi.waitFor(() => expect(state.text).toContain('"ok":true'))
    return { client, state }
  }

  it('is told the events, and the command does not reach the main layer', async () => {
    const f = await opened()
    expect(f.socket.publish('touch')).toBe(false)
    const { client, state } = await subscribe(f.path)
    expect(f.socket.publish('touch')).toBe(true)
    await vi.waitFor(() => expect(state.text).toBe('{"v":1,"ok":true}\n{"v":1,"event":"touch"}\n'))
    expect(f.commands).toEqual([])
    client.destroy()
    await vi.waitFor(() => expect(f.socket.publish('touch')).toBe(false))
  })

  it('stays past the idle time, and a newer one replaces it', async () => {
    const f = await opened(50)
    const first = await subscribe(f.path)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(first.state.closed).toBe(false)
    const second = await subscribe(f.path)
    await vi.waitFor(() => expect(first.state.closed).toBe(true))
    expect(f.socket.publish('fell')).toBe(true)
    await vi.waitFor(() => expect(second.state.text).toContain('"event":"fell"'))
    expect(first.state.text).not.toContain('event')
  })

  it('answers with the reason why a line is not shown, and with no other word', async () => {
    const f = await opened()
    const say = '{"v":1,"type":"say","text":"x"}\n'
    for (const reason of ['hidden', 'quiet']) {
      f.answerWith(reason)
      expect(await talk(f.path, say, 1)).toEqual([`{"v":1,"ok":false,"reason":"${reason}"}`])
    }
    f.answerWith('something-else')
    expect(await talk(f.path, say, 1)).toEqual(['{"v":1,"ok":true}'])
  })
})

describe('the question for the state of the official chat', () => {
  async function ask(readAiriState?: () => Promise<'idle' | 'no-model'>) {
    const dir = await mkdtemp(join(tmpdir(), 'ns-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const logger = new MemoryLogger()
    const commands: unknown[] = []
    const path = join(dir, 'run', 'natsume.sock')
    const result = await openControlSocket({
      path,
      logger,
      guard: createGuard({ clock: new FakeClock(), logger }),
      onCommand: command => commands.push(command),
      readAiriState,
    })
    if (!result.ok)
      throw new Error(result.reason)
    cleanups.push(() => result.socket.close())
    const [reply] = await talk(path, `${JSON.stringify({ v: 1, type: 'airi-state' })}\n`, 1)
    return { reply: JSON.parse(reply!) as unknown, commands, logger }
  }

  it('answers with the word, runs no command, and writes no log line for it', async () => {
    const { reply, commands, logger } = await ask(async () => 'no-model')
    expect(reply).toEqual({ v: 1, ok: true, state: 'no-model' })
    expect(commands).toEqual([])
    expect(JSON.stringify(logger)).not.toContain('no-model')
  })

  it('answers unknown when nothing can read the state, or the read fails', async () => {
    expect((await ask()).reply).toEqual({ v: 1, ok: true, state: 'unknown' })
    const failed = await ask(async () => {
      throw new Error('private text')
    })
    expect(failed.reply).toEqual({ v: 1, ok: true, state: 'unknown' })
    expect(JSON.stringify(failed.logger)).not.toContain('private text')
  })
})

describe('control socket: what was moved and the voice events', () => {
  it('answers `moved`, sends a voice event to the subscriber, and tells when the subscriber is gone', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-moved-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'natsume.sock')
    const logger = new MemoryLogger()
    let gone = 0
    const result = await openControlSocket({
      path,
      logger,
      guard: createGuard({ clock: new FakeClock(), logger }),
      onCommand: () => true,
      readMoved: () => ['voice'],
      onSubscriberGone: () => (gone += 1),
    })
    if (!result.ok)
      throw new Error('no socket')
    cleanups.push(() => result.socket.close())
    const [answer] = await talk(path, '{"v":1,"type":"moved"}\n', 1)
    expect(JSON.parse(answer!)).toEqual({ v: 1, ok: true, moved: ['voice'] })

    const subscriber = connect(path)
    let received = ''
    subscriber.on('data', chunk => (received += chunk.toString('utf8')))
    subscriber.write('{"v":1,"type":"subscribe"}\n')
    await vi.waitFor(() => expect(received).toContain('"ok":true'))
    result.socket.publishVoice({ event: 'speaking', id: 3, ms: 1200 })
    await vi.waitFor(() => expect(received).toContain('{"v":1,"event":"speaking","id":3,"ms":1200}'))
    expect(gone).toBe(0)
    subscriber.destroy()
    await vi.waitFor(() => expect(gone).toBe(1))
  })
})

describe('the question for her places', () => {
  it('answers with the places, whether she stays, and how the last trip ended, and runs no command', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-places-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'natsume.sock')
    const logger = new MemoryLogger()
    const commands: ControlCommand[] = []
    const place = { screen: 0, on: 'floor' as const, x: 300, sit: false, puts: 3, takes: 0, back: 0, times: [3, 0, 0] as [number, number, number], at: 1 }
    const result = await openControlSocket({
      path,
      logger,
      guard: createGuard({ clock: new FakeClock(), logger }),
      onCommand: command => commands.push(command),
      readPlaces: () => ({ places: [place], stay: true, last: { why: 'bored', result: 'no-path' } }),
    })
    if (!result.ok)
      throw new Error('no socket')
    cleanups.push(() => result.socket.close())
    const [answer] = await talk(path, '{"v":1,"type":"places"}\n', 1)
    expect(JSON.parse(answer!)).toEqual({ v: 1, ok: true, places: [place], stay: true, last: { why: 'bored', result: 'no-path' } })
    expect(commands).toEqual([])
  })
})

describe('control socket: a question of `ask`', () => {
  interface Asked {
    question: { text: string, opened?: boolean }
    tell: (event: AskEvent) => void
    cancelled: boolean
  }

  async function opened(options: { idleMs?: number, full?: boolean, without?: boolean } = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-ask-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const path = join(dir, 'natsume.sock')
    const logger = new MemoryLogger()
    const asked: Asked[] = []
    const result = await openControlSocket({
      path,
      logger,
      guard: createGuard({ clock: new FakeClock(), logger }),
      idleMs: options.idleMs,
      onCommand: () => true,
      ...(options.without
        ? {}
        : {
            onAsk: (question, tell) => {
              if (options.full)
                return undefined
              const one: Asked = { question, tell, cancelled: false }
              asked.push(one)
              return () => {
                one.cancelled = true
              }
            },
          }),
    })
    if (!result.ok)
      throw new Error(result.reason)
    cleanups.push(() => result.socket.close())
    return { path, asked, logger }
  }

  function send(path: string, line: Record<string, unknown>) {
    const client = connect(path)
    cleanups.push(async () => { client.destroy() })
    const state = { lines: () => state.text.split('\n').filter(Boolean).map(text => JSON.parse(text) as Record<string, unknown>), text: '', closed: false }
    client.on('data', (chunk) => { state.text += chunk.toString('utf8') })
    client.on('close', () => { state.closed = true })
    client.write(`${JSON.stringify(line)}\n`)
    return { client, state }
  }

  const ask = { v: 1, type: 'ask', protocol: 1, text: 'MARKER-question' }

  it('writes each event, and ends the connection after the last one', async () => {
    const f = await opened()
    const { state } = send(f.path, ask)
    await vi.waitFor(() => expect(f.asked).toHaveLength(1))
    expect(f.asked[0]!.question).toEqual({ text: 'MARKER-question', opened: undefined })
    f.asked[0]!.tell({ ask: 'sent' })
    f.asked[0]!.tell({ ask: 'done', text: '答', confirmed: true })
    f.asked[0]!.tell({ ask: 'update', text: 'late' })
    await vi.waitFor(() => expect(state.closed).toBe(true))
    expect(state.lines()).toEqual([{ v: 1, ask: 'sent' }, { v: 1, ask: 'done', text: '答', confirmed: true }])
    expect(f.asked[0]!.cancelled).toBe(false)
    expect(f.logger.text).not.toContain('MARKER')
  })

  it('takes the question back when the connection closes', async () => {
    const f = await opened()
    const { client } = send(f.path, ask)
    await vi.waitFor(() => expect(f.asked).toHaveLength(1))
    client.destroy()
    await vi.waitFor(() => expect(f.asked[0]!.cancelled).toBe(true))
  })

  it('keeps a question that waits past the idle time', async () => {
    const f = await opened({ idleMs: 50 })
    const { state } = send(f.path, ask)
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(state.closed).toBe(false)
    expect(f.asked[0]!.cancelled).toBe(false)
  })

  it('says its own version to another one, so that the sender can tell which side is old', async () => {
    const f = await opened()
    const { state } = send(f.path, { ...ask, protocol: 2 })
    await vi.waitFor(() => expect(state.lines()).toEqual([{ v: 1, ok: false, reason: 'version', protocol: 1 }]))
    expect(f.asked).toEqual([])
  })

  it('answers `invalid` to a line with a field that it does not know, as an older extension does to `ask`', async () => {
    const f = await opened()
    const { state } = send(f.path, { ...ask, model: 'x' })
    await vi.waitFor(() => expect(state.lines()).toEqual([{ v: 1, ok: false, reason: 'invalid' }]))
    expect(f.asked).toEqual([])
    expect(f.logger.text).not.toContain('MARKER')
  })

  it('takes one question on a connection', async () => {
    const f = await opened()
    const { client, state } = send(f.path, ask)
    await vi.waitFor(() => expect(f.asked).toHaveLength(1))
    client.write(`${JSON.stringify(ask)}\n`)
    await vi.waitFor(() => expect(state.lines()).toEqual([{ v: 1, ok: false, reason: 'busy' }]))
    expect(f.asked).toHaveLength(1)
  })

  it.each([['busy', { full: true }], ['not-ready', { without: true }]] as const)('answers "%s" when the question cannot be taken', async (reason, options) => {
    const f = await opened(options)
    const { state } = send(f.path, ask)
    await vi.waitFor(() => expect(state.lines()).toEqual([{ v: 1, ok: false, reason }]))
  })
})

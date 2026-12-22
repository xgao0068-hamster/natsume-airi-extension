import type { BodyInbound } from '../shared'
import type { MainLayerDeps } from './main-layer'
import type { OfficialWindow } from './official-windows'
import type { Rect } from './ports'
import type { StageWindowPort } from './stage-window'
import type { ChildEvents } from './supervisor'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { homeBounds, resizeAroundFeet } from './geometry'
import { MainLayer } from './main-layer'
import { FakeClock, FakeSocket, flush, MemoryLogger, talk } from './test-support'

const WORK_AREA: Rect = { x: 0, y: 0, width: 1440, height: 900 }
const HOME = homeBounds(WORK_AREA, 1)

class FakeStageWindow implements StageWindowPort {
  readonly id: number
  destroyed = false
  visible = false
  bounds: Rect
  ignoring: boolean[] = []
  posted: string[] = []
  shown = 0
  hidden = 0
  closed = false
  private stageHandler: ((raw: unknown) => void) | undefined
  private goneHandler: (() => void) | undefined
  private closedHandler: (() => void) | undefined

  constructor(id: number, bounds: Rect, private readonly events: string[]) {
    this.id = id
    this.bounds = bounds
  }

  isDestroyed = () => this.destroyed
  isVisible = () => this.visible
  getBounds = () => ({ ...this.bounds })
  setBounds = (bounds: Rect) => {
    this.bounds = { ...bounds }
  }

  showInactive = () => {
    this.visible = true
    this.shown += 1
    this.events.push('own-shown')
  }

  hide = () => {
    this.visible = false
    this.hidden += 1
  }

  setIgnoreMouse = (ignore: boolean) => {
    this.ignoring.push(ignore)
  }

  postToStage = (json: string) => {
    this.posted.push(json)
  }

  close = () => {
    this.closed = true
    this.destroyed = true
  }

  onStageMessage = (callback: (raw: unknown) => void) => {
    this.stageHandler = callback
  }

  onRendererGone = (callback: () => void) => {
    this.goneHandler = callback
  }

  onClosed = (callback: () => void) => {
    this.closedHandler = callback
  }

  /** The stage sends a message. */
  fromStage(message: unknown): void {
    this.stageHandler?.(message)
  }

  rendererGone(): void {
    this.goneHandler?.()
  }

  closedByUser(): void {
    this.destroyed = true
    this.closedHandler?.()
  }

  /** The messages that the stage got, decoded. */
  get toStage(): Array<Record<string, unknown>> {
    return this.posted.map(text => JSON.parse(text) as Record<string, unknown>)
  }
}

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
})

interface SetupOptions {
  owner?: string | undefined
  stage?: boolean
  body?: boolean
  channel?: boolean
  failWindow?: boolean
  officialWindows?: boolean
  /** How many official chat windows exist. The default is none. */
  chatWindows?: number
}

async function setup(options: SetupOptions = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'natsume-layer-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const socketPath = join(dir, 'natsume.sock')
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const events: string[] = []
  const windows: FakeStageWindow[] = []
  const sockets: FakeSocket[] = []
  const children: Array<{ events: ChildEvents, sent: BodyInbound[], killed: boolean }> = []
  const cursor = { x: 0, y: 0 }

  const official = {
    present: options.officialWindows !== false,
    visible: true,
    hides: 0,
    shows: 0,
    window: undefined as OfficialWindow | undefined,
  }
  official.window = {
    id: 500,
    isVisible: () => official.visible,
    isAlwaysOnTop: () => true,
    hasCharacterTitle: () => true,
    isChatPage: () => false,
    hide: () => {
      official.visible = false
      official.hides += 1
      events.push('official-hidden')
    },
    show: () => {
      official.visible = true
      official.shows += 1
    },
    isDestroyed: () => false,
  }

  const chats = Array.from({ length: options.chatWindows ?? 0 }, (_, index) => {
    const state = { visible: false, shows: 0 }
    const window: OfficialWindow = {
      id: 600 + index,
      isVisible: () => state.visible,
      isAlwaysOnTop: () => false,
      hasCharacterTitle: () => false,
      isChatPage: () => true,
      hide: () => {
        state.visible = false
      },
      show: () => {
        state.visible = true
        state.shows += 1
      },
      isDestroyed: () => false,
    }
    return { window, state }
  })

  const deps: MainLayerDeps = {
    clock,
    logger,
    ownerFilePath: '/home/user/natsume/body-owner',
    readText: async () => {
      if (options.owner === undefined && 'owner' in options)
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return options.owner ?? 'extension\n'
    },
    socketPath,
    checkAssets: async () => ({ stage: options.stage ?? true, body: options.body ?? false }),
    createStageWindow: (bounds) => {
      if (options.failWindow)
        throw new Error('no window')
      const window = new FakeStageWindow(windows.length + 1, bounds, events)
      windows.push(window)
      return window
    },
    display: {
      getCursor: () => ({ ...cursor }),
      getWorkArea: () => WORK_AREA,
    },
    listOfficialWindows: () => [...(official.present && official.window ? [official.window] : []), ...chats.map(chat => chat.window)],
    spawnBody: (childEvents) => {
      const child = { events: childEvents, sent: [] as BodyInbound[], killed: false }
      children.push(child)
      return {
        send: (message) => {
          child.sent.push(message)
        },
        kill: () => {
          child.killed = true
        },
      }
    },
    channel: options.channel
      ? {
          readConfigText: async () => JSON.stringify({ hostname: '127.0.0.1', authToken: 'TOKEN-MARKER-9f3a61', tlsConfig: null }),
          createSocket: (url) => {
            const socket = new FakeSocket(url)
            sockets.push(socket)
            return socket
          },
        }
      : undefined,
  }
  const layer = new MainLayer(deps)
  cleanups.push(() => layer.dispose())
  return { layer, clock, logger, events, windows, sockets, chats, children, official, cursor, socketPath, win: () => windows[windows.length - 1] as FakeStageWindow }
}

type Fixture = Awaited<ReturnType<typeof setup>>

/** Starts the layer and lets the stage say it is ready. */
async function startReady(options: SetupOptions = {}): Promise<Fixture> {
  const t = await setup(options)
  const result = await t.layer.start()
  expect(result).toEqual({ started: true })
  t.win().fromStage({ v: 1, type: 'stage.ready' })
  return t
}

const sendCommand = async (path: string, command: Record<string, unknown>) => (await talk(path, `${JSON.stringify(command)}\n`, 1)).map(line => JSON.parse(line) as Record<string, unknown>)

describe('main layer: start', () => {
  it('opens no window, no socket, and hides nothing, when the file does not say extension', async () => {
    for (const owner of ['hammerspoon\n', 'other', '']) {
      const t = await setup({ owner })
      expect(await t.layer.start()).toEqual({ started: false, reason: 'not-owner' })
      expect(t.windows).toHaveLength(0)
      expect(t.official.hides).toBe(0)
      await expect(stat(t.socketPath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(t.logger.lines).toHaveLength(1)
    }
  })

  it('treats a missing owner file as hammerspoon and logs one line', async () => {
    const t = await setup({ owner: undefined })
    expect(await t.layer.start()).toEqual({ started: false, reason: 'not-owner' })
    expect(t.logger.lines).toEqual(['[natsume] body-owner reason=missing openWindow=false'])
  })

  it('opens no window when the stage files are missing', async () => {
    const t = await setup({ stage: false })
    expect(await t.layer.start()).toEqual({ started: false, reason: 'stage-missing' })
    expect(t.windows).toHaveLength(0)
    expect(t.official.hides).toBe(0)
  })

  it('does not throw when the window cannot be made, and leaves the official window alone', async () => {
    const t = await setup({ failWindow: true })
    expect(await t.layer.start()).toEqual({ started: false, reason: 'window-failed' })
    expect(t.official.hides).toBe(0)
    expect(t.logger.text).toContain('window-failed error=Error')
  })

  it('opens the window at the home place, without showing it before the stage is ready', async () => {
    const t = await setup()
    await t.layer.start()
    expect(t.windows).toHaveLength(1)
    expect(t.win().bounds).toEqual(HOME)
    expect(t.win().shown).toBe(0)
    expect(t.official.hides).toBe(0)
  })

  it('shows the window without taking the focus, then hides the official window', async () => {
    const t = await startReady()
    expect(t.win().visible).toBe(true)
    expect(t.events).toEqual(['own-shown', 'official-hidden'])
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'visibility.set', visible: true })
  })

  it('logs when the stage never says it is ready, and does not hide the official window', async () => {
    const t = await setup()
    await t.layer.start()
    t.clock.advance(5000)
    expect(t.logger.text).toContain('stage-not-ready timeoutMs=5000')
    expect(t.official.hides).toBe(0)
  })

  it('does not ask the body for anything when its script is missing', async () => {
    const t = await startReady({ body: false })
    expect(t.children).toHaveLength(0)
    expect(t.logger.text).toContain('body-script-missing')
  })

  it('tries ten times to find the official window, logs one line at the end, and goes on', async () => {
    const t = await startReady({ officialWindows: false })
    t.clock.advance(8999)
    expect(t.logger.text).not.toContain('official-window-not-found')
    t.clock.advance(1)
    t.clock.advance(5000)
    expect(t.logger.lines.filter(line => line.includes('official-window-not-found'))).toHaveLength(1)
    expect(t.win().visible).toBe(true)
  })

  it('hides the official window when it shows up after the own window, as the host may load the extension first', async () => {
    const t = await startReady({ officialWindows: false })
    t.clock.advance(2500)
    t.official.present = true
    t.clock.advance(500)
    expect(t.official.visible).toBe(false)
    expect(t.official.hides).toBe(1)
    t.clock.advance(20_000)
    expect(t.official.hides).toBe(1)
    expect(t.logger.text).not.toContain('official-window-not-found')
  })

  it('stops looking for the official window when the extension stops', async () => {
    const t = await startReady({ officialWindows: false })
    await t.layer.dispose()
    t.official.present = true
    t.clock.advance(20_000)
    expect(t.official.hides).toBe(0)
  })

})

describe('main layer: the mouse', () => {
  it('lets clicks through, until the pointer is on the body', async () => {
    const t = await startReady()
    expect(t.win().ignoring).toEqual([true])
    t.win().fromStage({ v: 1, type: 'hit.region', rects: [{ x: 100, y: 240, width: 160, height: 280 }] })
    t.cursor.x = HOME.x + 150
    t.cursor.y = HOME.y + 300
    t.clock.advance(16)
    expect(t.win().ignoring).toEqual([true, false])
    t.cursor.x = HOME.x + 5
    t.cursor.y = HOME.y + 5
    t.clock.advance(16)
    expect(t.win().ignoring).toEqual([true, false, true])
  })

  it('moves the window with the pointer during a drag, and tells the body', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    expect(child).toBeDefined()
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    t.clock.advance(16)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 40 - 200, y: HOME.y + 100 - 50 })
    expect(t.win().bounds).toEqual({ ...HOME, x: HOME.x - 200, y: HOME.y - 50 })
    t.clock.advance(16)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: HOME.x + 40 - 300, y: HOME.y + 100 - 50 })
    expect(t.win().bounds).toEqual({ ...HOME, x: HOME.x - 300, y: HOME.y - 50 })
    const sent = child?.sent ?? []
    expect(sent[0]).toEqual({ v: 1, type: 'body.configure', tickHz: 60 })
    expect(sent[1]).toEqual({ v: 1, type: 'body.grab', x: HOME.x + 40, y: HOME.y + 100 })
    expect(sent[2]).toMatchObject({ v: 1, type: 'body.release' })
    const release = sent[2] as Extract<BodyInbound, { type: 'body.release' }>
    expect(release.vx).toBeLessThan(0)
  })

  it('takes the mouse for the whole drag, even when the pointer leaves the body', async () => {
    const t = await startReady()
    t.win().fromStage({ v: 1, type: 'hit.region', rects: [{ x: 100, y: 240, width: 160, height: 280 }] })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 150, y: HOME.y + 300 })
    t.cursor.x = 0
    t.cursor.y = 0
    t.clock.advance(100)
    expect(t.win().ignoring.at(-1)).toBe(false)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: 0, y: 0 })
    expect(t.win().ignoring.at(-1)).toBe(true)
  })

  it('drops a message of the stage that fails the check, and logs it without the value', async () => {
    const t = await startReady()
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: 'PRIVATE', y: 0 })
    t.win().fromStage({ v: 1, type: 'stage.ready', title: 'PRIVATE' })
    t.win().fromStage('PRIVATE')
    expect(t.logger.text).toContain('stage-message-rejected')
    expect(t.logger.text).not.toContain('PRIVATE')
  })

  it('logs only the size of a fault text of the stage', async () => {
    const t = await startReady()
    t.win().fromStage({ v: 1, type: 'stage.fault', message: 'PRIVATE-TEXT' })
    expect(t.logger.text).toContain('stage-fault chars=12')
    expect(t.logger.text).not.toContain('PRIVATE-TEXT')
  })
})

describe('main layer: the body process', () => {
  it('moves the window to the frames of the body, but not during a drag', async () => {
    const t = await startReady({ body: true })
    const frame = (seq: number, x: number, y: number, events: string[] = []) => ({ v: 1, type: 'body.frame', seq, x, y, standingOn: { kind: 'air' }, events })
    t.children[0]?.events.onMessage(frame(1, 300, 200))
    expect(t.win().bounds).toEqual({ ...HOME, x: 300, y: 200 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: 300, y: 200 })
    t.children[0]?.events.onMessage(frame(2, 900, 900))
    expect(t.win().bounds).toEqual({ ...HOME, x: 300, y: 200 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: 300, y: 200 })
    t.children[0]?.events.onMessage(frame(3, 500, 400, ['landed']))
    expect(t.win().bounds).toEqual({ ...HOME, x: 500, y: 400 })
    expect(t.children[0]?.sent.at(-1)).toEqual({ v: 1, type: 'body.configure', tickHz: 5 })
  })

  it('times and protects every message of the body process', async () => {
    const t = await startReady({ body: true })
    const frame = (seq: number, x: number) => ({ v: 1, type: 'body.frame', seq, x, y: 200, standingOn: { kind: 'air' }, events: [] })
    t.win().setBounds = () => {
      t.clock.block(9)
    }
    t.children[0]?.events.onMessage(frame(1, 300))
    expect(t.logger.text).toContain('slow-callback name=body-message')
    t.win().setBounds = () => {
      throw new Error('PRIVATE-WINDOW-TITLE')
    }
    expect(() => t.children[0]?.events.onMessage(frame(2, 400))).not.toThrow()
    expect(t.logger.text).toContain('callback-error name=body-message error=Error')
    expect(t.logger.text).not.toContain('PRIVATE-WINDOW-TITLE')
  })

  it('puts the window at home after the body restarted', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage({ v: 1, type: 'body.frame', seq: 1, x: 300, y: 200, standingOn: { kind: 'air' }, events: [] })
    t.children[0]?.events.onExit('1')
    t.clock.advance(200)
    expect(t.children).toHaveLength(2)
    expect(t.win().bounds).toEqual(HOME)
    expect(t.children[1]?.sent).toEqual([{ v: 1, type: 'body.configure', tickHz: 5 }])
  })

  it('disables the extension after three failures of the body, and shows the official window again', async () => {
    const t = await startReady({ body: true })
    for (let index = 0; index < 3; index += 1) {
      t.children[index]?.events.onExit('1')
      t.clock.advance(200)
    }
    await flush()
    expect(t.logger.text).toContain('body-disabled failures=3')
    expect(t.logger.text).toContain('extension-disabled reason=body-failed')
    expect(t.official.visible).toBe(true)
    expect(t.official.shows).toBe(1)
    expect(t.win().closed).toBe(true)
    await expect(stat(t.socketPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })
})

describe('main layer: the control socket', () => {
  it('makes a socket that takes the commands, and nothing in the log has their text', async () => {
    const t = await startReady()
    const secret = 'PRIVATE-CHAT-TEXT'
    expect(await sendCommand(t.socketPath, { v: 1, type: 'say', text: secret })).toEqual([{ v: 1, ok: true }])
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'bubble.show', text: secret })
    expect(t.logger.text).not.toContain(secret)
    expect(t.logger.text).toContain('control-command type=say')
  })

  it('does not send a command that is not on the list to the stage', async () => {
    const t = await startReady()
    const before = t.win().posted.length
    expect(await sendCommand(t.socketPath, { v: 1, type: 'quit' })).toEqual([{ v: 1, ok: false, reason: 'invalid' }])
    expect(t.win().posted.length).toBe(before)
  })

  it('hides and shows the window, with a message to the stage each time', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    expect(t.win().visible).toBe(false)
    expect(t.win().toStage.at(-1)).toEqual({ v: 1, type: 'visibility.set', visible: false })
    await sendCommand(t.socketPath, { v: 1, type: 'show' })
    expect(t.win().visible).toBe(true)
    expect(t.win().shown).toBe(2)
    expect(t.win().toStage.at(-1)).toEqual({ v: 1, type: 'visibility.set', visible: true })
  })

  it('hides the window while quiet, shows no bubble, and shows the window when quiet ends', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'meeting' })
    expect(t.win().visible).toBe(false)
    await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'hi' })
    await sendCommand(t.socketPath, { v: 1, type: 'react', name: 'smile' })
    expect(t.win().toStage.filter(message => message.type === 'bubble.show' || message.type === 'expression.set')).toEqual([])
    // A `show` while quiet does not break the quiet.
    await sendCommand(t.socketPath, { v: 1, type: 'show' })
    expect(t.win().visible).toBe(false)
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false })
    expect(t.win().visible).toBe(true)
  })

  it('does not show the window after quiet ends when it was hidden before', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false })
    expect(t.win().visible).toBe(false)
  })

  it('changes the size around the feet, and goes home with the size of the moment', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 2 })
    expect(t.win().bounds).toEqual(resizeAroundFeet(HOME, 2))
    expect(t.win().bounds.y + t.win().bounds.height).toBe(HOME.y + HOME.height)
    t.win().setBounds({ ...t.win().bounds, x: 5, y: 5 })
    await sendCommand(t.socketPath, { v: 1, type: 'home' })
    expect(t.win().bounds).toEqual(homeBounds(WORK_AREA, 2))
    expect(t.children[0]?.sent.at(-1)).toEqual({ v: 1, type: 'body.stop' })
  })

  it('shows a bubble for say and sets the expression for react', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'react', name: 'smile' })
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'expression.set', name: 'smile' })
  })

  it('keeps what it must say until the stage is ready', async () => {
    const t = await setup()
    await t.layer.start()
    await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'early' })
    expect(t.win().posted).toEqual([])
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'bubble.show', text: 'early' })
  })
})

describe('main layer: the official channel', () => {
  it('connects to the loopback port, and sends up only what the rules allow', async () => {
    const t = await startReady({ channel: true })
    await flush()
    const socket = t.sockets[0] as FakeSocket
    expect(socket.url).toBe('ws://127.0.0.1:6121/ws')
    socket.open()
    socket.receive({ type: 'module:authenticated', data: { authenticated: true } })
    const identity = (socket.uplink[1]?.data as { identity: unknown }).identity
    socket.receive({ type: 'extension:module:announced', data: { name: 'natsume', identity } })
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { content: 'PRIVATE-CHAT-TEXT' } } })
    expect(socket.uplink.map(event => event.type)).toEqual(['module:authenticate', 'extension:module:announce'])
    expect(t.logger.text).toContain('chat-message chars=17')
    expect(t.logger.text).not.toContain('PRIVATE-CHAT-TEXT')
    expect(t.logger.text).not.toContain('TOKEN-MARKER-9f3a61')
    // The text goes to the stage, and only there.
    expect(JSON.stringify(t.win().posted)).toContain('PRIVATE-CHAT-TEXT')
  })

  it('does not start the client when the window does not open', async () => {
    const t = await setup({ owner: 'hammerspoon', channel: true })
    await t.layer.start()
    await flush()
    expect(t.sockets).toHaveLength(0)
  })
})

async function readyChannel(t: Fixture): Promise<FakeSocket> {
  await flush()
  const socket = t.sockets[t.sockets.length - 1] as FakeSocket
  socket.open()
  socket.receive({ type: 'module:authenticated', data: { authenticated: true } })
  const identity = (socket.uplink[1]?.data as { identity: unknown }).identity
  socket.receive({ type: 'extension:module:announced', data: { name: 'natsume', identity } })
  return socket
}

function answer(socket: FakeSocket, content: string): void {
  socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { role: 'assistant', content } } })
}

function types(t: Fixture): string[] {
  return t.win().toStage.map(message => String(message.type))
}

describe('main layer: the reaction to an answer', () => {
  it('shows the bubble and moves the mouth, and stops the mouth at the end', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '好的，我来看看。')
    const posted = t.win().toStage
    expect(posted).toContainEqual({ v: 1, type: 'bubble.show', text: '好的，我来看看。', ttlMs: 2500 })
    const speech = posted.find(message => message.type === 'speech.start') as { durationMs: number }
    expect(speech.durationMs).toBeGreaterThan(0)
    // No clear words: no face is sent.
    expect(types(t)).not.toContain('expression.set')
    t.clock.advance(speech.durationMs - 1)
    expect(types(t)).not.toContain('speech.stop')
    t.clock.advance(1)
    expect(types(t).at(-1)).toBe('speech.stop')
  })

  it('sets a face from clear words, and not again within the least gap', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '搞定了，已完成。')
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'expression.set', name: 'smile' })
    answer(socket, '很遗憾，这一步失败了。')
    expect(t.win().toStage.filter(message => message.type === 'expression.set')).toHaveLength(1)
    t.clock.advance(6000)
    answer(socket, '这次失败了，抱歉。')
    expect(t.win().toStage.filter(message => message.type === 'expression.set').at(-1)).toEqual({ v: 1, type: 'expression.set', name: 'sad' })
  })

  it('shows an answer that comes twice only once', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '一样的话')
    answer(socket, '一样的话')
    expect(t.win().toStage.filter(message => message.type === 'bubble.show')).toHaveLength(1)
  })

  it('does not read the complete event, and does not show a message that is not from the assistant', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    socket.receive({ type: 'output:gen-ai:chat:complete', data: { message: { role: 'assistant', content: 'COMPLETE-TEXT' } } })
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { role: 'user', content: 'USER-TEXT' } } })
    expect(JSON.stringify(t.win().posted)).not.toContain('COMPLETE-TEXT')
    expect(JSON.stringify(t.win().posted)).not.toContain('USER-TEXT')
  })

  it('cuts a long answer to 200 characters with an ellipsis', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '字'.repeat(500))
    const bubble = t.win().toStage.find(message => message.type === 'bubble.show') as { text: string }
    expect(Array.from(bubble.text)).toHaveLength(200)
    expect(bubble.text.endsWith('…')).toBe(true)
  })

  it('shows one short bubble for tool calls in a row, without the call itself', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    socket.receive({ type: 'output:gen-ai:chat:tool-call', data: { toolCall: { toolName: 'SECRET-TOOL', args: 'SECRET-ARGS' } } })
    socket.receive({ type: 'output:gen-ai:chat:tool-call', data: {} })
    expect(t.win().toStage.filter(message => message.type === 'bubble.show')).toHaveLength(1)
    expect(JSON.stringify(t.win().posted)).not.toContain('SECRET')
    expect(t.logger.text).not.toContain('SECRET')
  })

  it('shows nothing while it is quiet, and stops the mouth when quiet starts', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '先说一句')
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'meeting' })
    expect(types(t).indexOf('speech.stop')).toBeGreaterThan(types(t).indexOf('speech.start'))
    expect(types(t)).toContain('bubble.hide')
    const before = t.win().posted.length
    answer(socket, '安静时的话')
    socket.receive({ type: 'output:gen-ai:chat:tool-call', data: {} })
    expect(t.win().posted).toHaveLength(before)
  })

  it('shows no error when the channel drops, stops the mouth, and reacts again after the reconnect', async () => {
    const t = await startReady({ channel: true })
    const first = await readyChannel(t)
    answer(first, '第一句话')
    first.drop()
    expect(types(t).at(-1)).toBe('speech.stop')
    expect(t.win().toStage.filter(message => message.type === 'bubble.show')).toHaveLength(1)
    expect(t.logger.text).not.toContain('stage-fault')
    t.clock.advance(500)
    const second = await readyChannel(t)
    expect(second).not.toBe(first)
    // The same text is not taken for a repeat after a reconnect.
    answer(second, '第一句话')
    expect(t.win().toStage.filter(message => message.type === 'bubble.show')).toHaveLength(2)
  })

  it('stops the speech timer when it is disposed', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '一句话')
    await t.layer.dispose()
    expect(t.clock.pending).toBe(0)
  })
})

describe('main layer: opening the official chat', () => {
  it('shows the one chat window', async () => {
    const t = await startReady({ chatWindows: 1 })
    t.win().fromStage({ v: 1, type: 'chat.open' })
    expect(t.chats[0]?.state.shows).toBe(1)
    expect(types(t)).not.toContain('bubble.show')
  })

  it('says in the bubble how to open it when there is no chat window', async () => {
    const t = await startReady()
    t.win().fromStage({ v: 1, type: 'chat.open' })
    expect(t.win().toStage.find(message => message.type === 'bubble.show')).toMatchObject({ text: expect.stringContaining('官方') })
  })

  it('does not guess when there are two chat windows', async () => {
    const t = await startReady({ chatWindows: 2 })
    t.win().fromStage({ v: 1, type: 'chat.open' })
    expect(t.chats.map(chat => chat.state.shows)).toEqual([0, 0])
    expect(types(t)).toContain('bubble.show')
  })
})

describe('main layer: stop and failure', () => {
  it('shows the official window again, closes the window, and removes the socket', async () => {
    const t = await startReady({ body: true, channel: true })
    expect(t.official.visible).toBe(false)
    await t.layer.dispose()
    expect(t.official.visible).toBe(true)
    expect(t.win().closed).toBe(true)
    expect(t.children[0]?.killed).toBe(true)
    await expect(stat(t.socketPath)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(t.clock.pending).toBe(0)
  })

  it('shows the official window first, before it closes its own', async () => {
    const t = await startReady()
    const order: string[] = []
    const window = t.win()
    const originalClose = window.close
    window.close = () => {
      order.push(`own-closed official-visible=${t.official.visible}`)
      originalClose()
    }
    await t.layer.dispose()
    expect(order).toEqual(['own-closed official-visible=true'])
  })

  it('shows nothing twice when it is stopped twice', async () => {
    const t = await startReady()
    await t.layer.dispose()
    await t.layer.dispose()
    expect(t.official.shows).toBe(1)
  })

  it('does not show a window that it did not hide', async () => {
    const t = await startReady({ officialWindows: false })
    await t.layer.dispose()
    expect(t.official.shows).toBe(0)
  })

  it('stops, and shows the official window, when the window is closed from outside', async () => {
    const t = await startReady()
    t.win().closedByUser()
    await flush()
    expect(t.official.visible).toBe(true)
    expect(t.logger.text).toContain('stage-window-closed')
  })

  it('makes the window again after a crash of its renderer, and gives up after three in a row', async () => {
    const t = await startReady()
    for (let crash = 1; crash <= 3; crash += 1) {
      t.win().rendererGone()
      expect(t.windows).toHaveLength(crash + 1)
      expect(t.win().bounds).toEqual(HOME)
      expect(t.official.visible).toBe(false)
    }
    t.win().rendererGone()
    await flush()
    expect(t.windows).toHaveLength(4)
    expect(t.logger.text).toContain('renderer-gone restarts=4 action=disable')
    expect(t.official.visible).toBe(true)
  })

  it('counts the crashes again after the stage was ready', async () => {
    const t = await startReady()
    for (let round = 0; round < 5; round += 1) {
      t.win().rendererGone()
      t.win().fromStage({ v: 1, type: 'stage.ready' })
    }
    expect(t.windows).toHaveLength(6)
    expect(t.official.visible).toBe(false)
  })

  it('logs a callback that takes more than 5 ms', async () => {
    const t = await setup()
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    const window = t.win()
    const original = window.setIgnoreMouse
    window.setIgnoreMouse = (ignore) => {
      t.clock.block(8)
      original(ignore)
    }
    t.win().fromStage({ v: 1, type: 'hit.region', rects: [{ x: 0, y: 0, width: 10, height: 10 }] })
    t.cursor.x = HOME.x + 5
    t.cursor.y = HOME.y + 5
    t.clock.advance(16)
    expect(t.logger.text).toContain('slow-callback name=mouse-gate')
  })
})

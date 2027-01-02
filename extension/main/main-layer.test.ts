import type { BodyInbound } from '../shared'
import type { FrameOut } from '../body/character'
import type { ActionName } from '../shared/performances'
import type { ActionPreview } from './action-preview'
import type { MainLayerDeps } from './main-layer'
import type { ControlSocketStart } from './control-socket'
import type { OfficialWindow } from './official-windows'
import type { Rect } from './ports'
import type { StageWindowPort } from './stage-window'
import type { ChildEvents } from './supervisor'
import type { SpawnVoice } from './voice-child'
import type { PowerEvent, SpawnWatch } from './desk'
import type { VoiceInbound } from '../voice/messages'
import type { WatchInbound } from '../watch/messages'
import type { ListenInbound } from '../listen/messages'
import type { SpawnListen } from './listen'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { REPLY_LANGUAGE_RULE } from './channel-client'
import { openControlSocket } from './control-socket'
import { Director } from './director'
import { FRAME_SIZE, frameIn, SIDE_ROOM, windowSizeFor } from '../shared/stage-frame'
import { createCharacter } from '../body/character'
import { Japanese } from '../voice/ja'
import { Player } from '../voice/player'
import { Synth } from '../voice/synth'
import { Voice } from '../voice/voice'
import { dockBounds, homeBounds, resizeAroundFeet } from './geometry'
import { MOVED_ITEMS } from './moved'
import { frameShift } from './screen-fit'
import { loadPlacement } from './placement-store'
import { RAYCAST_COMMANDS } from '../shared/usage'
import { QUESTION_COPIED_TEXT, QUESTION_DRAFT_TEXT } from './reactions'
import { MainLayer } from './main-layer'
import { LayerHost } from './revive'
import { PART_STOPPED_NOTICES, STOPPED_NO_WAKE_NOTICE, STOPPED_NOTICE } from './stop-notices'
import { CROUCH_STILL_MS } from './life/cute'
import { SCENE_MIN_GAP_MS } from './life/selector'
import { GREETING_JAPANESE, GREETING_TIMES } from '../shared/greetings'
import { ACTION_MS } from '../shared/performances'
import { rig } from '../watch/test-support'
import { listenInboundChannel } from '../listen/messages'
import { PrefsCheckout } from '../sync/checkout'
import { LEGACY_NAMES } from '../sync/merge'
import { watchInboundChannel } from '../watch/messages'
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

  nativeId = () => 4242
  capture?: () => Promise<Uint8Array | undefined>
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
  /** Lets her blink and do small actions by herself. */
  idle?: boolean
  /** What the system tells of its idle time. The time of day is then the clock of the test. */
  idleState?: { seconds: number, locked: boolean }
  stage?: boolean
  body?: boolean
  channel?: boolean
  failWindow?: boolean
  officialWindows?: boolean
  /** Gives the layer a place to keep the size and the Dock place. */
  placement?: boolean
  /** What the kept file holds. A missing value is a missing file. */
  placementText?: string
  /** What the file of the places holds. With it the layer may send her on a trip. */
  spotsText?: string
  /** How many official chat windows exist. The default is none. */
  chatWindows?: number
  /** The work areas of all displays. The first is the main one. The default is one display. */
  screens?: Rect[]
  /** The full frames of the displays. Without it the display port does not tell them. */
  displayBounds?: Rect[]
  displayRates?: number[]
  /** A key for each work area. Without it the display port does not tell the displays apart. */
  screenKeys?: string[]
  /** What the file of the sizes of the displays holds. */
  sizesText?: string
  openControl?: typeof openControlSocket
  /** The parts that run, one on each line. A missing value is none, so that a spec tries one part alone. */
  moved?: string
  /** Names no parts, so the layer runs what it runs on a Mac. */
  allParts?: boolean
  /** Gives the layer a place to keep the switch of the greeting for Raycast, so it greets. */
  summon?: boolean
  /** Gives the layer the settings and their window. */
  settings?: MainLayerDeps['settings']
  /** Gives the layer what the menu of her head needs. It collects what was given to `open`. */
  opened?: string[][]
  /** What `voice.json` holds. Without it the voice has no place to keep its settings. */
  voiceText?: string
  /** Gives the layer the listen process. */
  listen?: boolean
  listenFiles?: string
  /** What reaches DeepSeek and the official page. With it, answers of the chat are read aloud. */
  chatReading?: MainLayerDeps['chatReading']
  /** What the official chat says of itself. */
  chatState?: MainLayerDeps['readOfficialChatState']
  /** Where the count of use is kept. */
  usage?: string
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
  const voices: Array<{ events: Parameters<SpawnVoice>[0], sent: VoiceInbound[], killed: boolean }> = []
  const desks: Array<{ events: Parameters<SpawnWatch>[0], sent: WatchInbound[], killed: boolean }> = []
  const listens: Array<{ events: Parameters<SpawnListen>[0], sent: ListenInbound[], killed: boolean }> = []
  const powerCallbacks: Array<(event: PowerEvent) => void> = []
  const cursor = { x: 0, y: 0 }
  const writes: Array<{ path: string, text: string }> = []
  const systemCallbacks: Array<(kind: 'wake' | 'unlock' | 'screens') => void> = []
  const systemWatch = { stopped: 0 }

  const screens = options.screens ?? [WORK_AREA]
  const shownWatchers = new Set<() => void>()
  const quitListeners = new Set<() => void>()
  const official = {
    present: options.officialWindows !== false,
    visible: true,
    opacity: 1,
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
    getOpacity: () => official.opacity,
    setOpacity: (opacity) => {
      official.opacity = opacity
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
    settings: options.settings,
    ...(options.chatReading ? { chatReading: options.chatReading } : {}),
    ...(options.chatState ? { readOfficialChatState: options.chatState } : {}),
    ...(options.usage ? { usage: { dir: options.usage } } : {}),
    ...(options.opened ? { menu: { home: '/home/user', open: args => void options.opened!.push(args) } } : {}),
    // No small actions by themselves, and always the first candidate: what a test sees stays fixed.
    performance: { idle: options.idle ?? false, random: () => 0, hour: () => 12, ...(options.idleState ? { wall: () => clock.now() } : {}) },
    ...(options.idleState ? { readIdle: () => ({ ...options.idleState! }) } : {}),
    ...(options.allParts ? {} : { parts: new Set(MOVED_ITEMS.filter(item => options.moved?.split('\n').some(line => line.trim() === item))) }),
    readText: async (path) => {
      if (path.endsWith('placement.json')) {
        if (options.placementText === undefined)
          throw Object.assign(new Error('missing'), { code: 'ENOENT' })
        return options.placementText
      }
      if (path.endsWith('screen-sizes.json') && options.sizesText !== undefined)
        return options.sizesText
      if (path.endsWith('places.json'))
        return options.spotsText ?? ''
      throw Object.assign(new Error('missing'), { code: 'ENOENT' })
    },
    socketPath,
    summon: options.summon
      ? {
          read: async () => {
            throw new Error('missing')
          },
          write: async (text) => {
            writes.push({ path: 'raycast-greet.json', text })
          },
        }
      : undefined,
    voice: {
      checkAssets: async () => true,
      spawn: (handlers) => {
        const child = { sent: [] as VoiceInbound[], killed: false, events: handlers }
        voices.push(child)
        return { send: message => child.sent.push(message), kill: () => (child.killed = true) }
      },
      ...(options.voiceText === undefined
        ? {}
        : { settings: { read: async () => options.voiceText!, write: async (text: string) => void writes.push({ path: 'voice.json', text }) } }),
    },
    desk: {
      checkAssets: async () => true,
      spawn: (handlers) => {
        const child = { sent: [] as WatchInbound[], killed: false, events: handlers }
        desks.push(child)
        return { send: message => child.sent.push(message), kill: () => (child.killed = true) }
      },
      watchPower: (callback) => {
        powerCallbacks.push(callback)
        return () => {}
      },
    },
    ...(options.listen
      ? {
          listen: {
            checkAssets: async () => true,
            files: {
              read: async () => {
                if (options.listenFiles === undefined)
                  throw new Error('missing')
                return options.listenFiles
              },
              write: async (text: string) => void writes.push({ path: 'listen-files.json', text }),
            },
            spawn: (handlers: Parameters<SpawnListen>[0]) => {
              const child = { sent: [] as ListenInbound[], killed: false, events: handlers }
              listens.push(child)
              return { send: (message: ListenInbound) => void child.sent.push(message), kill: () => void (child.killed = true) }
            },
          },
        }
      : {}),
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
      getWorkArea: () => screens[0] as Rect,
      getWorkAreas: () => screens.map(area => ({ ...area })),
      ...(options.displayBounds ? { getDisplayBounds: () => options.displayBounds!.map(area => ({ ...area })) } : {}),
      ...(options.displayRates ? { getDisplayRates: () => [...options.displayRates!] } : {}),
      ...(options.screenKeys ? { getScreens: () => screens.map((area, i) => ({ key: options.screenKeys![i]!, bounds: { ...area } })) } : {}),
    },
    watchOfficialWindows: (callback) => {
      shownWatchers.add(callback)
      return () => {
        shownWatchers.delete(callback)
      }
    },
    onQuit: (callback) => {
      quitListeners.add(callback)
      return () => {
        quitListeners.delete(callback)
      }
    },
    openControl: options.openControl,
    listOfficialWindows: () => [...(official.present && official.window ? [official.window] : []), ...chats.map(chat => chat.window)],
    placement: options.placement
      ? {
          path: '/home/user/natsume/placement.json',
          writeText: async (path, text) => {
            writes.push({ path, text })
          },
        }
      : undefined,
    spots: options.spotsText === undefined
      ? undefined
      : {
          path: '/home/user/natsume/places.json',
          writeText: async (path, text) => {
            writes.push({ path, text })
          },
        },
    onSystemEvent: (callback) => {
      systemCallbacks.push(callback)
      return () => {
        systemWatch.stopped += 1
      }
    },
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
  /** The official app shows its character window again, as when it is opened a second time. */
  const officialShowsItself = () => {
    official.visible = true
    for (const watcher of [...shownWatchers])
      watcher()
  }
  return { layer, deps, clock, logger, events, windows, sockets, chats, children, voices, desks, listens, powerCallbacks, official, officialShowsItself, shownWatchers, quitListeners, screens, cursor, socketPath, writes, systemCallbacks, systemWatch, win: () => windows[windows.length - 1] as FakeStageWindow }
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
  // Until PRO-1599 the window opened only when `body-owner` said `extension`, and each part ran only when
  // `moved` named it. Both files were the handover from Hammerspoon. A Mac may still have them.
  it.each([
    ['none of them', undefined],
    ['what the handover left behind', { 'body-owner': 'extension\n', 'moved': 'voice\nsettings\nlisten\n' }],
    ['files that give it all back to Hammerspoon', { 'body-owner': 'hammerspoon\n', 'moved': '' }],
  ] as const)('opens the window and starts every part, with %s on disk', async (_name, files) => {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-layer-old-files-'))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    const t = await setup({
      allParts: true,
      listen: true,
      settings: {
        statePath: join(folder, 'state.json'),
        checkAssets: async () => true,
        createWindow: () => ({ push: () => {}, beatStatus: () => {}, focus: () => {}, close: () => {} }),
        run: async () => ({ code: 44, stdout: '' }),
        get: async () => 200,
        cacheDir: join(folder, 'tts'),
        logsDir: join(folder, 'logs'),
        pickApp: async () => undefined,
      },
    })
    const read = t.deps.readText
    const asked: string[] = []
    t.deps.readText = async (path) => {
      const name = path.slice(path.lastIndexOf('/') + 1)
      asked.push(name)
      return (files as Record<string, string> | undefined)?.[name] ?? read(path)
    }
    expect(await t.layer.start()).toEqual({ started: true })
    expect([t.windows.length, t.voices.length, t.desks.length, t.listens.length]).toEqual([1, 1, 1, 1])
    expect(asked).not.toContain('body-owner')
    expect(asked).not.toContain('moved')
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
  it('interrupts a hold without throwing and rejects late input in a game', async () => {
    const t = await startReady({ body: true, chatWindows: 1 })
    const drag = { v: 1, type: 'drag', x: HOME.x + 40, y: HOME.y + 100 }
    t.win().fromStage({ ...drag, phase: 'start' })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'game' })
    expect(t.win().ignoring.at(-1)).toBe(true)
    expect(motions(t).at(-1)).toMatchObject({ state: 'standing' })
    const child = t.children[0]!
    expect(child.sent.some(message => message.type === 'body.home')).toBe(true)
    const count = child.sent.length
    child.events.onMessage({ v: 1, type: 'body.pointer', windowId: 4242, phase: 'down', x: 1, y: 1, localX: 1, localY: 1, t: 10, double: false })
    t.win().fromStage({ ...drag, phase: 'end' })
    t.win().fromStage({ ...drag, phase: 'start' })
    t.win().fromStage({ v: 1, type: 'menu.open', x: 1, y: 1 })
    t.win().fromStage({ v: 1, type: 'chat.open' })
    expect(child.sent).toHaveLength(count)
    expect(t.chats[0]!.state.shows).toBe(0)
    expect(t.win().toStage.some(message => message.type === 'pointer.native')).toBe(false)
  })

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
    // The body process has to know where the window is: the pointer alone does not say.
    expect(sent[1]).toEqual({ v: 1, type: 'body.grab', x: HOME.x + 40, y: HOME.y + 100, windowX: HOME.x, windowY: HOME.y })
    // The pointer and the window go to the body while she is held, so that it can look for a window to sit on.
    expect(sent[2]).toEqual({ v: 1, type: 'body.drag', x: HOME.x + 40 - 200, y: HOME.y + 100 - 50, windowX: HOME.x - 200, windowY: HOME.y - 50 })
    expect(sent[3]).toMatchObject({ v: 1, type: 'body.release', windowX: HOME.x - 300, windowY: HOME.y - 50 })
    const release = sent[3] as Extract<BodyInbound, { type: 'body.release' }>
    expect(release.vx).toBeLessThan(0)
    // The stage shows her held from the press on.
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'motion.set', state: 'held' })
  })

  it('holds her by the collar: the window glides until the grip point of the carried pose is under the pointer', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE, grip: { x: 180, y: 280 } })
    // The press is at her feet, 100 points right of the corner and 400 below.
    const press = { x: HOME.x + 100, y: HOME.y + 400 }
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', ...press })
    expect(t.win().bounds).toEqual(HOME)
    t.clock.advance(140)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', ...press })
    expect(t.win().bounds).toEqual({ ...HOME, x: press.x - 180, y: press.y - 280 })
    t.clock.advance(16)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: press.x + 50, y: press.y })
    expect(t.win().bounds).toEqual({ ...HOME, x: press.x + 50 - 180, y: press.y - 280 })
  })

  it('keeps a dragged window below the top of the display of the pointer, so her head and the line stay on the screen', async () => {
    const display = { x: 0, y: 0, width: 1440, height: 900 }
    const t = await startReady({ body: true, screens: [{ x: 0, y: 25, width: 1440, height: 875 }], displayBounds: [display] })
    const from = t.win().bounds
    // The press is 100 points right of the corner and 400 below, so the pointer at the top asks for a window at -400.
    const press = { x: from.x + 100, y: from.y + 400 }
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', ...press })
    t.clock.advance(20)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: press.x, y: 0 })
    expect(t.win().bounds).toEqual({ ...from, y: 0 })
    expect(t.children[0]?.sent.at(-1)).toMatchObject({ type: 'body.drag', y: 0, windowY: 0 })
    t.clock.advance(20)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: press.x, y: 0 })
    expect(t.win().bounds).toEqual({ ...from, y: 0 })
    expect(t.children[0]?.sent.at(-1)).toMatchObject({ type: 'body.release', windowY: 0 })
  })

  it('does not stop a dragged window at the top of a display that has another one above it', async () => {
    const lower = { x: 0, y: 0, width: 1440, height: 900 }
    const upper = { x: 0, y: -900, width: 1440, height: 900 }
    const t = await startReady({ body: true, screens: [lower, upper], displayBounds: [lower, upper] })
    const from = t.win().bounds
    const press = { x: from.x + 100, y: from.y + 400 }
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', ...press })
    t.clock.advance(20)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: press.x, y: 10 })
    expect(t.win().bounds).toEqual({ ...from, y: 10 - 400 })
  })

  it('takes no account of a display that is only above the room at the side of the window', async () => {
    const lower = { x: 0, y: 0, width: 1440, height: 900 }
    // It ends where the frame of the home place begins.
    const upper = { x: 0, y: -900, width: 1440 - FRAME_SIZE.width - 24, height: 900 }
    const t = await startReady({ body: true, screens: [lower], displayBounds: [lower, upper] })
    const from = t.win().bounds
    const press = { x: from.x + 200, y: from.y + 400 }
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', ...press })
    t.clock.advance(20)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: press.x, y: 0 })
    expect(t.win().bounds).toEqual({ ...from, y: 0 })
  })

  it('does not move the window to a grip point at the press: it keeps the grab until the stage tells one', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 100, y: HOME.y + 400 })
    t.clock.advance(500)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 110, y: HOME.y + 410 })
    expect(t.win().bounds).toEqual({ ...HOME, x: HOME.x + 10, y: HOME.y + 10 })
  })

  it('sends the pointer and the window to the body about 60 times a second at most, while she is held', async () => {
    const t = await startReady({ body: true })
    const drags = () => t.children[0]?.sent.filter(message => message.type === 'body.drag') ?? []
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    t.clock.advance(4)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 50, y: HOME.y + 100 })
    t.clock.advance(4)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 60, y: HOME.y + 100 })
    expect(drags()).toHaveLength(1)
    t.clock.advance(16)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 70, y: HOME.y + 100 })
    expect(drags()).toHaveLength(2)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: HOME.x + 70, y: HOME.y + 100 })
    t.clock.advance(100)
    expect(drags()).toHaveLength(2)
  })

  it('shows the carried pose with the speed of the pointer, at most once in 33 ms', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    for (let i = 1; i <= 6; i++) {
      t.clock.advance(16)
      t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 40 + 16 * i, y: HOME.y + 100 })
    }
    const held = motions(t).filter(message => message.state === 'held')
    // The press, then one for about each 33 ms of the 96 ms of moves.
    expect(held.length).toBeGreaterThanOrEqual(3)
    expect(held.length).toBeLessThanOrEqual(5)
    expect(held.at(-1)?.vx).toBeCloseTo(1000, 0)
    expect(held.at(-1)?.vy).toBe(0)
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

  it('stays and is silent with a quiet that has no reason, also through a show (PRO-1590)', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true })
    expect(t.win().visible).toBe(true)
    expect(await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'hi' })).toEqual([{ v: 1, ok: false, reason: 'quiet' }])
    expect(await sendCommand(t.socketPath, { v: 1, type: 'show' })).toEqual([{ v: 1, ok: true }])
    expect(t.win().visible).toBe(true)
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false })
    expect(await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'hi' })).toEqual([{ v: 1, ok: true }])
  })

  it('comes out, still silent, with a show after a hide and a quiet (PRO-1590)', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true })
    await sendCommand(t.socketPath, { v: 1, type: 'show' })
    expect(t.win().visible).toBe(true)
    expect(await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'hi' })).toEqual([{ v: 1, ok: false, reason: 'quiet' }])
  })

  it.each(['dnd', 'meeting'])('says in the answer of a show that %s still hides her (PRO-1590)', async (reason) => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason })
    expect(await sendCommand(t.socketPath, { v: 1, type: 'show' })).toEqual([{ v: 1, ok: true, blocked: reason }])
    expect(t.win().visible).toBe(false)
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
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    expect(t.win().bounds).toEqual(resizeAroundFeet(HOME, 1.5))
    expect(t.win().bounds.y + t.win().bounds.height).toBe(HOME.y + HOME.height)
    t.win().setBounds({ ...t.win().bounds, x: 5, y: 5 })
    await sendCommand(t.socketPath, { v: 1, type: 'home' })
    expect(t.win().bounds).toEqual(homeBounds(WORK_AREA, 1.5))
    expect(t.children[0]?.sent.at(-1)).toEqual({ v: 1, type: 'body.stop' })
    expect(t.children[0]?.sent.at(-2)).toEqual({ v: 1, type: 'body.home', windowX: homeBounds(WORK_AREA, 1.5).x, windowY: homeBounds(WORK_AREA, 1.5).y })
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

describe('main layer: the account of the stage (PRO-1275)', () => {
  const stats = {
    seconds: 10,
    hertz: 60,
    tier: 'full',
    restFps: 30,
    movingFps: 60,
    width: 600,
    height: 1000,
    resolution: 2,
    models: 1,
    breeze: true,
    sheen: true,
    extras: true,
    game: false,
    paces: [{ name: 'rest', ms: 10_000, frames: 300, entered: 0 }],
    why: [],
    parts: [{ name: 'frame', calls: 300, ms: 900 }],
    messages: [{ name: 'gaze.set', count: 4, ms: 0.2 }],
  }
  const ask = (t: Fixture) => sendCommand(t.socketPath, { v: 1, type: 'stage-stats' })
  const asked = (t: Fixture) => t.win().toStage.filter(message => message.type === 'stats.measure')

  it('has the stage count, and answers the question with what comes back', async () => {
    const t = await startReady()
    const reply = ask(t)
    await vi.waitFor(() => expect(asked(t)).toEqual([{ v: 1, type: 'stats.measure', ms: 10_000 }]))
    // A second question does not start a second count.
    expect(await ask(t)).toEqual([{ v: 1, ok: false, reason: 'not-ready' }])
    expect(asked(t)).toHaveLength(1)
    t.win().fromStage({ v: 1, type: 'stats.report', stats })
    expect(await reply).toEqual([{ v: 1, ok: true, stats }])
  })

  it('gives up when no answer comes, and keeps no question for a page that is not ready', async () => {
    const t = await startReady()
    const reply = ask(t)
    await vi.waitFor(() => expect(asked(t)).toHaveLength(1))
    t.clock.advance(15_000)
    expect(await reply).toEqual([{ v: 1, ok: false, reason: 'not-ready' }])

    const early = await setup()
    await early.layer.start()
    expect(await ask(early)).toEqual([{ v: 1, ok: false, reason: 'not-ready' }])
    early.win().fromStage({ v: 1, type: 'stage.ready' })
    expect(asked(early)).toEqual([])
  })
})

describe('the question for a picture of her window (PRO-1592)', () => {
  it('gives the capture of her window only when the stage is ready', async () => {
    const early = await setup()
    await early.layer.start()
    early.win().capture = async () => new Uint8Array([137, 80, 78, 71])
    expect(await sendCommand(early.socketPath, { v: 1, type: 'snapshot' })).toEqual([{ v: 1, ok: false, reason: 'not-ready' }])
    early.win().fromStage({ v: 1, type: 'stage.ready' })
    expect(await sendCommand(early.socketPath, { v: 1, type: 'snapshot' })).toEqual([{ v: 1, ok: true, png: 'iVBORw==' }])
  })
})

const FIGURE = { x: 40, y: 90, width: 280, height: 428 }
const airFrame = (seq: number, extra: Record<string, unknown> = {}) => ({
  v: 1,
  type: 'body.frame',
  seq,
  x: 300,
  y: 200,
  standingOn: { kind: 'air' },
  vx: 100,
  vy: 200,
  events: [],
  ...extra,
})
const dockFrame = (seq: number, x: number, events: string[] = []) => ({ v: 1, type: 'body.frame', seq, x, y: 380, standingOn: { kind: 'dock' }, events })

// The body watchdog and the placement save both fire after one second.
function waitForPlacement(t: Fixture, seq: number) {
  t.clock.advance(500)
  t.children[0]?.events.onMessage({ v: 1, type: 'body.heartbeat', seq })
  t.clock.advance(500)
}

const motions = (t: Fixture) => t.win().toStage.filter(message => message.type === 'motion.set')

const sitFrame = (seq: number, below: boolean, extra: Record<string, unknown> = {}) => ({
  v: 1,
  type: 'body.frame',
  seq,
  x: 300,
  y: 100,
  standingOn: { kind: 'window', windowId: 7 },
  sitting: { below },
  events: ['landed'],
  ...extra,
})
const seatHints = (t: Fixture) => t.win().toStage.filter(message => message.type === 'seat.hint')

describe('main layer: the world of the body', () => {
  it('tells the body the screen, the window, the drawn body, and the number of the window, once the stage knows the figure', async () => {
    const t = await startReady({ body: true })
    expect(t.children[0]?.sent.some(message => message.type === 'body.world')).toBe(false)
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(t.children[0]?.sent.at(-1)).toEqual({
      v: 1,
      type: 'body.world',
      workArea: WORK_AREA,
      windowWidth: HOME.width,
      windowHeight: HOME.height,
      windowX: HOME.x,
      windowY: HOME.y,
      figure: FIGURE,
      ownWindowId: 4242,
    })
  })

  it('tells the body where the seat line and the soles of the sit pose are, and sends the world again when they change', async () => {
    const t = await startReady({ body: true })
    const worlds = () => t.children[0]?.sent.filter(message => message.type === 'body.world') ?? []
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(worlds().at(-1)).not.toHaveProperty('sit')
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE, sit: { seatY: 390, bottom: 514 }, grip: { x: 180, y: 280 } })
    expect(worlds()).toHaveLength(2)
    expect(worlds().at(-1)).toMatchObject({ figure: FIGURE, sit: { seatY: 390, bottom: 514 } })
    // The grip point is for the drag of the main layer. The body does not need it.
    expect(worlds().at(-1)).not.toHaveProperty('grip')
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE, sit: { seatY: 390, bottom: 514 }, grip: { x: 181, y: 280 } })
    expect(worlds()).toHaveLength(2)
  })

  it('does not send the same world twice, and sends it again when the figure changes', async () => {
    const t = await startReady({ body: true })
    const worlds = () => t.children[0]?.sent.filter(message => message.type === 'body.world').length
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(worlds()).toBe(1)
    // The window moves: the place in the world message is not part of the comparison.
    t.win().setBounds({ ...t.win().bounds, x: 5, y: 5 })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(worlds()).toBe(1)
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: { ...FIGURE, width: 300 } })
    expect(worlds()).toBe(2)
  })

  it('gives the body the way of her step, and the stage the frame of the step with each move of the window', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE, stride: 44.5 })
    expect(t.children[0]?.sent.at(-1)).toMatchObject({ type: 'body.world', stride: 44.5 })
    const walks = () => t.win().toStage.filter(message => message.type === 'walk.set')
    t.children[0]?.events.onMessage({ ...dockFrame(1, 500), own: true, walk: { dir: -1, phase: 0.25, speed: -44, loop: true, pace: 'hurry' } })
    expect(t.win().bounds).toMatchObject({ x: 500, y: 380 })
    expect(walks()).toEqual([{ v: 1, type: 'walk.set', dir: -1, phase: 0.25, speed: -44, loop: true, pace: 'hurry' }])
    // The end of the walk is told once.
    t.children[0]?.events.onMessage(dockFrame(2, 489))
    t.children[0]?.events.onMessage(dockFrame(3, 489))
    expect(walks().slice(1)).toEqual([{ v: 1, type: 'walk.set', dir: 0 }])
  })

  it('sends the world to the new body after a restart', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    t.children[0]?.events.onExit('1')
    t.clock.advance(200)
    expect(t.children).toHaveLength(2)
    expect(t.children[1]?.sent.map(message => message.type)).toEqual(['body.configure', 'body.world'])
  })

  it('sends nothing to the body when there is no body process', async () => {
    const t = await startReady()
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(t.children).toHaveLength(0)
  })

  it('goes to the Dock edge after a wake, an unlock, and a change of screens, with the world again', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    for (const kind of ['wake', 'unlock', 'screens'] as const) {
      const before = t.children[0]?.sent.length ?? 0
      t.systemCallbacks[0]?.(kind)
      const sent = t.children[0]?.sent.slice(before) ?? []
      expect(sent.map(message => message.type), kind).toEqual(['body.world', 'body.home'])
    }
  })

  it('stops watching the system when it stops', async () => {
    const t = await startReady()
    expect(t.systemWatch.stopped).toBe(0)
    await t.layer.dispose()
    expect(t.systemWatch.stopped).toBe(1)
  })

  it('tells the body to go home when she is shown again, and when a meeting ends', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    expect(t.children[0]?.sent.some(message => message.type === 'body.home')).toBe(false)
    await sendCommand(t.socketPath, { v: 1, type: 'show' })
    expect(t.children[0]?.sent.at(-1)).toEqual({ v: 1, type: 'body.home' })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'meeting' })
    const before = t.children[0]?.sent.length ?? 0
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false })
    expect(t.children[0]?.sent.slice(before)).toEqual([{ v: 1, type: 'body.home' }])
  })
})

describe('main layer: the pose and the lines', () => {
  it('shows the air with the speed, at most once in 33 ms, and the landing once', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    child?.events.onMessage(airFrame(1))
    child?.events.onMessage(airFrame(2, { vx: 120 }))
    expect(motions(t)).toEqual([{ v: 1, type: 'motion.set', state: 'air', vx: 100, vy: 200 }])
    t.clock.advance(40)
    child?.events.onMessage(airFrame(3, { vx: 130 }))
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'air', vx: 130, vy: 200 })
    child?.events.onMessage(dockFrame(4, 300, ['landed']))
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'landing' })
    const count = motions(t).length
    child?.events.onMessage(dockFrame(5, 300))
    expect(motions(t)).toHaveLength(count)
  })

  it('passes a hit on to the pose, without the 33 ms limit in the air', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    const wall = { kind: 'wall', vx: 900, vy: 100 }
    const ground = { kind: 'land', vx: -200, vy: 1500 }
    child?.events.onMessage(airFrame(1))
    child?.events.onMessage(airFrame(2, { vx: -40, impact: wall }))
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'air', vx: -40, vy: 200, impact: wall })
    child?.events.onMessage({ ...dockFrame(3, 300, ['landed']), impact: ground })
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'landing', impact: ground })
  })

  it('a release that lands at once shows the landing after the held pose', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 10, y: HOME.y + 10 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: HOME.x + 10, y: HOME.y + 10 })
    t.children[0]?.events.onMessage(dockFrame(1, HOME.x, ['landed']))
    expect(motions(t).map(message => message.state)).toEqual(['held', 'landing'])
  })

  it('shows the sit pose when the body says she sits, with the board when she sits below the top edge', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    child?.events.onMessage(sitFrame(1, false))
    expect(motions(t)).toEqual([{ v: 1, type: 'motion.set', state: 'sitting', board: false }])
    // The same frames again do not repeat the message.
    child?.events.onMessage(sitFrame(2, false, { events: [] }))
    expect(motions(t)).toHaveLength(1)
    child?.events.onMessage(sitFrame(3, true, { events: [] }))
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'sitting', board: true })
  })

  it('tells the stage again when quiet turns while she stands, so it adds nothing of its own', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'game' })
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'standing', calm: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false, reason: 'game' })
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'standing' })
  })

  it('tells the stage again when quiet turns while she sits, so her seat stops and moves on', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(sitFrame(1, true))
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true })
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'sitting', board: true, calm: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false })
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'sitting', board: true })
  })

  it('shows her standing when the seat ends without a fall: a game, a restart, or being called home', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    child?.events.onMessage(sitFrame(1, true))
    child?.events.onMessage(dockFrame(2, HOME.x))
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'standing' })
  })

  it('shows the air and the landing after the seat ends in a fall, as it does for any window', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    child?.events.onMessage(sitFrame(1, false))
    child?.events.onMessage(airFrame(2))
    expect(motions(t).at(-1)).toMatchObject({ state: 'air' })
    child?.events.onMessage(dockFrame(3, 300, ['landed']))
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'landing' })
  })

  it('holds her again from the seat: the carried pose shows, and the board goes with the state', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(sitFrame(1, true))
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'held' })
    // A frame while she is held does not move the window or the pose.
    t.children[0]?.events.onMessage(sitFrame(2, true, { events: [] }))
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'held' })
  })

  it('passes the line of the seat to the stage while she is held, and the end of it', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    child?.events.onMessage({ v: 1, type: 'body.hint', state: 'hint', x1: 400, x2: 600, y: 500 })
    expect(seatHints(t)).toEqual([{ v: 1, type: 'seat.hint', state: 'hint', x1: 400, x2: 600, y: 500 }])
    child?.events.onMessage({ v: 1, type: 'body.hint', state: 'sure', x1: 400, x2: 600, y: 500 })
    expect(seatHints(t).at(-1)).toMatchObject({ state: 'sure' })
    child?.events.onMessage({ v: 1, type: 'body.hint', state: 'off' })
    expect(seatHints(t).at(-1)).toEqual({ v: 1, type: 'seat.hint', state: 'off' })
  })

  it('drops a line that comes after the drag ended, but passes the end of it', async () => {
    const t = await startReady({ body: true })
    const child = t.children[0]
    child?.events.onMessage({ v: 1, type: 'body.hint', state: 'sure', x1: 400, x2: 600, y: 500 })
    expect(seatHints(t)).toEqual([])
    child?.events.onMessage({ v: 1, type: 'body.hint', state: 'off' })
    expect(seatHints(t)).toEqual([{ v: 1, type: 'seat.hint', state: 'off' }])
  })

  it('shows her standing again after the release when there is no body process to throw her', async () => {
    const t = await startReady()
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 10, y: HOME.y + 10 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: HOME.x + 10, y: HOME.y + 10 })
    expect(motions(t).map(message => message.state)).toEqual(['held', 'standing'])
  })

  it('says the line of a closed window and of a shaking window, with the face of each', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(airFrame(1, { events: ['left-window', 'say-close'] }))
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'bubble.show', text: '……掉下来了。' })
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'expression.set', name: 'surprised' })
    t.children[0]?.events.onMessage(airFrame(2, { events: ['say-shake'] }))
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'bubble.show', text: '……喂。' })
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'expression.set', name: 'angry' })
  })

  it('says nothing while it is quiet', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'game' })
    t.children[0]?.events.onMessage(airFrame(1, { events: ['say-close', 'say-shake'] }))
    expect(t.win().toStage.filter(message => message.type === 'bubble.show')).toEqual([])
  })
})

describe('main layer: a game, a meeting, and do-not-disturb', () => {
  it('a game keeps her in sight, tells the body, and keeps her quiet', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'game' })
    expect(t.win().visible).toBe(true)
    expect(t.children[0]?.sent.at(-1)).toEqual({ v: 1, type: 'body.game', on: true })
    await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'hi' })
    expect(t.win().toStage.filter(message => message.type === 'bubble.show')).toEqual([])
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false })
    expect(t.children[0]?.sent.at(-1)).toEqual({ v: 1, type: 'body.game', on: false })
    await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'hi' })
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'bubble.show', text: 'hi' })
  })

  it('a meeting and do-not-disturb hide her, a game on top of them does not show her, and the end of the meeting shows her in the game', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'dnd' })
    expect(t.win().visible).toBe(false)
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'game' })
    expect(t.win().visible).toBe(false)
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false, reason: 'dnd' })
    expect(t.win().visible).toBe(true)
    expect(t.children[0]?.sent.filter(message => message.type === 'body.game')).toEqual([{ v: 1, type: 'body.game', on: true }])
  })

  it('tells the body about the game again after it restarted', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'game' })
    t.children[0]?.events.onExit('1')
    t.clock.advance(200)
    expect(t.children[1]?.sent).toContainEqual({ v: 1, type: 'body.game', on: true })
  })
})

describe('main layer: what is kept between two runs', () => {
  it('writes the size and Dock position a second after the last change', async () => {
    const t = await startReady({ body: true, placement: true })
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    expect(t.writes).toEqual([])
    t.clock.advance(1000)
    expect(t.writes).toEqual([{ path: '/home/user/natsume/placement.json', text: '{"v":1,"scale":1.5}\n' }])
    t.children[0]?.events.onMessage(dockFrame(1, 300))
    t.children[0]?.events.onMessage(dockFrame(2, 340))
    waitForPlacement(t, 3)
    // The left side of the frame is kept, not that of the window.
    expect(t.writes.at(-1)?.text).toBe(`{"v":1,"scale":1.5,"dockX":${340 + 1.5 * SIDE_ROOM},"dockY":${380 + 0.75 * FRAME_SIZE.height}}\n`)
    expect(t.writes).toHaveLength(2)
    // Nothing changed: nothing is written again.
    t.children[0]?.events.onMessage(dockFrame(4, 340))
    waitForPlacement(t, 5)
    waitForPlacement(t, 6)
    expect(t.writes).toHaveLength(2)
  })

  it('does not keep a place from the air, or from a window', async () => {
    const t = await startReady({ body: true, placement: true })
    t.children[0]?.events.onMessage(airFrame(1))
    t.children[0]?.events.onMessage({ v: 1, type: 'body.frame', seq: 2, x: 500, y: 100, standingOn: { kind: 'window', windowId: 8 }, events: ['landed'] })
    t.clock.advance(3000)
    expect(t.writes).toEqual([])
  })

  it('writes what is left when it stops', async () => {
    const t = await startReady({ body: true, placement: true })
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    await t.layer.dispose()
    expect(t.writes.at(-1)?.text).toBe('{"v":1,"scale":1.5}\n')
  })

  it('starts with the kept size at the kept place on the Dock', async () => {
    const t = await startReady({ placement: true, placementText: '{"v":1,"scale":1.5,"dockX":200}' })
    expect(t.windows[0]?.bounds).toEqual(dockBounds(WORK_AREA, 1.5, 200))
  })

  it('keeps the window inside the screen when the kept place is outside it', async () => {
    const t = await startReady({ placement: true, placementText: '{"v":1,"scale":1,"dockX":99999}' })
    const bounds = t.windows[0]?.bounds
    expect(bounds?.x).toBe(WORK_AREA.width - FRAME_SIZE.width - SIDE_ROOM)
    expect(bounds?.y).toBe(HOME.y)
  })

  it('starts at home when the file is missing, wrong, or has a field that it should not have', async () => {
    for (const text of [undefined, 'not json', '{"v":1,"scale":99}', '{"v":2,"scale":1}', '{"v":1,"scale":1,"title":"x"}']) {
      const t = await startReady({ placement: true, ...(text === undefined ? {} : { placementText: text }) })
      expect(t.windows[0]?.bounds, `${text}`).toEqual(HOME)
    }
  })

  it('does not break when the file cannot be written, and logs the name of the error only', async () => {
    const t = await setup({ placement: true, body: true })
    // Replaces the writer of the layer through the dependencies of this fixture.
    const layerDeps = (t.layer as unknown as { deps: MainLayerDeps }).deps
    layerDeps.placement = {
      path: '/home/user/natsume/placement.json',
      writeText: async () => {
        throw new Error('PRIVATE-PATH-MARKER')
      },
    }
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 2 })
    t.clock.advance(1000)
    await flush()
    expect(t.logger.text).toContain('placement-save-failed error=Error')
    expect(t.logger.text).not.toContain('PRIVATE-PATH-MARKER')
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
    // The switch for Chinese replies is on by default, so its fixed rule goes up too, and nothing else.
    expect(socket.uplink.map(event => event.type)).toEqual(['module:authenticate', 'extension:module:announce', 'context:update'])
    expect(socket.uplink[2]?.data.text).toBe(REPLY_LANGUAGE_RULE)
    expect(socket.sent.join('')).not.toContain('PRIVATE-CHAT-TEXT')
    expect(t.logger.text).toContain('chat-message chars=17')
    expect(t.logger.text).not.toContain('PRIVATE-CHAT-TEXT')
    expect(t.logger.text).not.toContain('TOKEN-MARKER-9f3a61')
    // The text goes to the stage, and only there.
    expect(JSON.stringify(t.win().posted)).toContain('PRIVATE-CHAT-TEXT')
  })

  it('does not start the client when the window does not open', async () => {
    const t = await setup({ failWindow: true, channel: true })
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

describe('main layer: a question of Raycast (PRO-1600)', () => {
  /** One connection of a question, and the lines that came back on it. */
  function askOver(path: string, text: string) {
    const client = connect(path)
    const state = { text: '', closed: false }
    client.on('data', (chunk) => { state.text += chunk.toString('utf8') })
    client.on('close', () => { state.closed = true })
    client.write(`${JSON.stringify({ v: 1, type: 'ask', protocol: 1, text })}\n`)
    return { client, state }
  }

  it('goes up on the channel after the rule, its answer comes back, and a stop says that the next one did not go', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    const first = askOver(t.socketPath, 'PRIVATE-QUESTION')
    await vi.waitFor(() => expect(first.state.text).toContain('"ask":"sent"'))
    expect(socket.uplink.slice(-2).map(event => event.type)).toEqual(['context:update', 'input:text'])
    expect(socket.uplink.at(-1)?.data).toEqual({ text: 'PRIVATE-QUESTION' })
    const second = askOver(t.socketPath, 'SECOND-QUESTION')
    await vi.waitFor(() => expect(second.state.text).toContain('"ahead":1'))

    await t.layer.dispose()
    await vi.waitFor(() => expect(first.state.closed && second.state.closed).toBe(true))
    expect(first.state.text).toContain('{"v":1,"ask":"failed","code":"restarted","afterSend":true}')
    expect(second.state.text).toContain('{"v":1,"ask":"failed","code":"restarted","afterSend":false}')
    expect(socket.uplink.filter(event => event.type === 'input:text')).toHaveLength(1)
    expect(t.logger.text).not.toContain('PRIVATE-QUESTION')
    expect(t.logger.text).not.toContain('SECOND-QUESTION')
  })

  it('is answered while she is hidden', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    const asked = askOver(t.socketPath, '在吗')
    await vi.waitFor(() => expect(asked.state.text).toContain('"ask":"sent"'))
    socket.receive({ type: 'output:gen-ai:chat:complete', data: { text: '在吗', message: { role: 'assistant', content: '在。' } } })
    await vi.waitFor(() => expect(asked.state.text).toContain('{"v":1,"ask":"done","text":"在。","confirmed":true}'))
  })
})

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

  it.each([false, true])('starts the gap only when the first face after code plays (cancel: %s)', async (cancel) => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    const faces = () => t.win().toStage.filter(message => message.type === 'expression.set').map(message => message.name)
    // The last sentence starts 36 characters into a 40-character answer (6120 ms).
    answer(socket, '字段是 `id`。' + '字'.repeat(26) + '。搞定了。')
    t.clock.advance(6119)
    expect(faces()).toEqual([])
    if (cancel) {
      answer(socket, '失败了。')
      t.clock.advance(1)
      expect(faces()).toEqual(['sad'])
      return
    }
    t.clock.block(101)
    t.clock.advance(0)
    expect(faces()).toEqual(['smile'])
    t.clock.advance(5999)
    answer(socket, '失败了。')
    t.clock.advance(2000)
    answer(socket, '成功了。')
    expect(faces()).toEqual(['smile'])
    t.clock.advance(1)
    answer(socket, '已经搞定了。')
    expect(faces()).toEqual(['smile', 'smile'])
  })

  it('shows an answer that comes twice only once', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '一样的话')
    answer(socket, '一样的话')
    expect(t.win().toStage.filter(message => message.type === 'bubble.show')).toHaveLength(1)
  })

  it('waits once at the original speech deadline after a repeated question', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    const question = '要现在开始吗？'
    answer(socket, question)
    const speech = t.win().toStage.find(message => message.type === 'speech.start') as { durationMs: number }
    const waits = () => t.win().toStage.filter(message => message.type === 'expression.set' && message.name === 'thinking')
    t.clock.advance(100)
    answer(socket, question)
    expect(types(t).filter(type => type === 'bubble.show' || type === 'speech.start')).toEqual(['bubble.show', 'speech.start'])
    t.clock.advance(speech.durationMs - 101)
    expect(waits()).toHaveLength(0)
    t.clock.advance(1)
    expect(waits()).toHaveLength(1)
    t.clock.advance(100)
    expect(waits()).toHaveLength(1)
  })

  it.each([false, true])('keeps both later faces of a long answer (repeat: %s)', async (repeat) => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    const text = '文件已经整理好了，这一次搞定了。后面那一步却失败了，只好晚一点再试一次。不过让我想想还有什么别的办法可以用。最后提醒你注意身体，早点休息。'
    answer(socket, text)
    t.clock.advance(100)
    if (repeat)
      answer(socket, text)
    t.clock.advance(30_000)
    expect(t.win().toStage.filter(message => message.type === 'expression.set').map(message => message.name))
      .toEqual(['smile', 'sad', 'thinking'])
  })

  it.each(['new answer', 'quiet'])('cancels the pending wait on %s', async (change) => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '要现在开始吗？')
    t.clock.advance(100)
    if (change === 'quiet')
      await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'meeting' })
    else
      answer(socket, '现在开始。')
    t.clock.advance(10_000)
    expect(t.win().toStage.filter(message => message.type === 'expression.set' && message.name === 'thinking')).toHaveLength(0)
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

/** DeepSeek and the official page, as the reading of an answer sees them. All words are made up. */
function reading(reply = 'うん、晴れだよ。', official: 'on' | 'off' | 'unknown' = 'off') {
  const requests: string[] = []
  const state = { reply, official, status: 200, hang: false }
  const ports: NonNullable<MainLayerDeps['chatReading']> = {
    fetch: async (_url, init) => {
      requests.push(init.body)
      if (state.hang)
        return new Promise<never>(() => {})
      return { status: state.status, text: async () => JSON.stringify({ choices: [{ message: { content: state.reply } }] }) }
    },
    readKey: async () => 'KEY-MARKER',
    officialVoice: async () => state.official,
  }
  return { ports, requests, state }
}

describe('main layer: an answer of the chat is read aloud (PRO-1585)', () => {
  async function reads(given = reading(), options: SetupOptions = {}) {
    const t = await setup({ moved: 'voice\n', channel: true, chatReading: given.ports, ...options })
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    // The switch is on, as after the settings were read. The tests of the settings check the switch itself.
    Reflect.set(t.layer, 'readAnswers', true)
    const socket = await readyChannel(t)
    const voice = () => t.voices.at(-1)!
    const say = async (content: string, id?: string) => {
      socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { role: 'assistant', content, ...(id === undefined ? {} : { id }) } } })
      await flush()
    }
    const said = () => t.voices.flatMap(child => child.sent).filter(message => message.type === 'voice.say')
    const stops = () => voice().sent.filter(message => message.type === 'voice.stop').length
    const posted = (type: string) => t.win().toStage.filter(message => message.type === type)
    const send = async (command: object) => sendCommand(t.socketPath, { v: 1, ...command })
    return { ...t, ...given, socket, voice, say, said, stops, posted, send }
  }

  it('shows the Chinese bubble at once, says Japanese, and moves the mouth with the real sound only', async () => {
    const t = await reads()
    await t.say('今天是晴天。')
    expect(t.posted('bubble.show')).toMatchObject([{ text: '今天是晴天。' }])
    expect(t.posted('speech.start')).toEqual([])
    expect(t.said()).toMatchObject([{ text: '今天是晴天。', japanese: 'うん、晴れだよ。', waitMs: 10_000 }])
    const { id } = t.said()[0] as { id: number }
    t.voice().events.onMessage({ v: 1, type: 'voice.started', id, durationMs: 1800 })
    expect(t.posted('speech.start')).toMatchObject([{ durationMs: 1800 }])
    t.voice().events.onMessage({ v: 1, type: 'voice.ended', id })
    expect(t.posted('speech.stop')).toHaveLength(1)
    expect(t.logger.text).toContain('chat-reading result=spoken')
    const body = JSON.parse(t.requests[0]!) as { thinking: unknown, messages: Array<{ content: string }> }
    expect(body.thinking).toEqual({ type: 'disabled' })
    expect(body.messages[1]!.content).toBe('今天是晴天。')
    for (const secret of ['今天是晴天', 'うん、晴れ', 'KEY-MARKER'])
      expect(t.logger.text).not.toContain(secret)
  })

  it('takes two sentences of a Japanese answer, and asks nothing', async () => {
    const t = await reads()
    await t.say('今日はいい天気だね。散歩しようか。傘はいらないよ。')
    expect(t.requests).toEqual([])
    expect(t.said()).toMatchObject([{ japanese: '今日はいい天気だね。散歩しようか。' }])
  })

  it('does not send the code of a long answer', async () => {
    const t = await reads()
    await t.say('步骤如下：\n- 先打开文件\n- 再保存\n```js\nconst marker = 1\n```\n就这样。')
    expect(t.requests[0]).toContain('先打开文件')
    expect(t.requests[0]).toContain('（代码）')
    expect(t.requests[0]).not.toContain('const marker')
  })

  it.each([['no kana', 'OK.'], ['simplified characters', '这个は晴れだ。']])('does not synthesize a reply with %s', async (_name, reply) => {
    const t = await reads(reading(reply))
    await t.say('今天是晴天。')
    expect(t.said()).toEqual([])
    expect(t.logger.text).toContain('chat-reading result=rejected')
  })

  it('keeps only the bubble when the request fails, and does not try again', async () => {
    const given = reading()
    given.state.status = 500
    const t = await reads(given)
    await t.say('今天是晴天。')
    t.clock.advance(20_000)
    await flush()
    expect(t.requests).toHaveLength(1)
    expect(t.said()).toEqual([])
    expect(t.posted('speech.start')).toEqual([])
    expect(t.logger.text).toContain('chat-reading result=failed-http')
  })

  it('keeps only the bubble when the voice cannot make the sound', async () => {
    const t = await reads()
    await t.say('今天是晴天。')
    const { id } = t.said()[0] as { id: number }
    t.voice().events.onMessage({ v: 1, type: 'voice.silent', id })
    expect(t.posted('bubble.show')).toHaveLength(1)
    expect(t.posted('speech.start')).toEqual([])
    expect(t.said()).toHaveLength(1)
    expect(t.logger.text).toContain('chat-reading result=silent')
  })

  it('gives up after the timeout', async () => {
    const given = reading()
    given.state.hang = true
    const t = await reads(given)
    await t.say('今天是晴天。')
    t.clock.advance(6000)
    await flush()
    expect(t.said()).toEqual([])
    expect(t.logger.text).toContain('chat-reading result=failed-timeout')
  })

  it.each([
    ['muted', { type: 'voice-gate', muted: true, listening: false, meeting: false }],
    ['a recording', { type: 'voice-gate', muted: false, listening: true, meeting: false }],
    ['a meeting', { type: 'voice-gate', muted: false, listening: false, meeting: true }],
    ['do not disturb', { type: 'quiet', on: true, reason: 'dnd' }],
    ['a game', { type: 'quiet', on: true, reason: 'game' }],
  ])('sends no request and says nothing with %s', async (_name, command) => {
    const t = await reads()
    await t.send(command)
    await t.say('今天是晴天。')
    expect(t.requests).toEqual([])
    expect(t.said()).toEqual([])
  })

  it.each(['on', 'unknown'] as const)('leaves it to the mouth of before when the official voice is %s', async (official) => {
    const t = await reads(reading(undefined, official))
    await t.say('今天是晴天。')
    expect(t.requests).toEqual([])
    expect(t.said()).toEqual([])
    expect(t.posted('speech.start')).toHaveLength(1)
  })

  it('stops the old reading for a new answer', async () => {
    const t = await reads()
    await t.say('第一句。', 'a')
    const { id } = t.said()[0] as { id: number }
    t.voice().events.onMessage({ v: 1, type: 'voice.started', id, durationMs: 5000 })
    await t.say('第二句。', 'b')
    expect(t.stops()).toBe(1)
    expect(t.posted('speech.stop')).toHaveLength(1)
    expect(t.said()).toHaveLength(2)
  })

  it('stops when the official chat answers again after it was at rest: a new question', async () => {
    let chat: 'idle' | 'answering' = 'answering'
    const t = await reads(reading(), { chatState: async () => chat })
    await t.say('今天是晴天。')
    // The turn of this answer is not over yet.
    t.clock.advance(500)
    await flush()
    expect(t.stops()).toBe(0)
    chat = 'idle'
    t.clock.advance(500)
    await flush()
    chat = 'answering'
    t.clock.advance(500)
    await flush()
    expect(t.stops()).toBe(1)
  })

  it('reads the same answer one time, also when the event comes again later', async () => {
    const t = await reads()
    await t.say('今天是晴天。', 'same')
    // Past the time in which the same text counts as one answer.
    t.clock.advance(3500)
    await t.say('今天是晴天。', 'same')
    expect(t.requests).toHaveLength(1)
    expect(t.said()).toHaveLength(1)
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

// ---------------------------------------------------------------------------
// One body: the official window stays hidden, and one of the two is always there
// ---------------------------------------------------------------------------

describe('main layer: the official window that is shown again', () => {
  it('is hidden again at once when the official app shows it', async () => {
    const t = await startReady()
    t.officialShowsItself()
    expect(t.official.visible).toBe(false)
    expect(t.official.hides).toBe(2)
    // It is not seen in the moment before it is hidden.
    expect(t.official.opacity).toBe(0)
  })

  it('is hidden again when no event tells it, however late', async () => {
    const t = await startReady()
    t.clock.advance(120_000)
    t.official.visible = true
    t.clock.advance(500)
    expect(t.official.visible).toBe(false)
  })

  it('is hidden also when it shows up long after the start', async () => {
    const t = await startReady({ officialWindows: false })
    t.clock.advance(60_000)
    t.official.present = true
    t.clock.advance(500)
    expect(t.official.visible).toBe(false)
  })

  it('stays hidden while she is hidden by a command, and comes back as it was when the extension stops', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    t.officialShowsItself()
    expect(t.official.visible).toBe(false)
    await t.layer.dispose()
    expect(t.official.visible).toBe(true)
    expect(t.official.opacity).toBe(1)
    expect(t.shownWatchers.size).toBe(0)
    t.officialShowsItself()
    expect(t.official.visible).toBe(true)
  })

  it('is hidden when she comes back from a quiet that began before the page was ready', async () => {
    const t = await setup()
    await t.layer.start()
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'meeting' })
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    expect(t.official.visible).toBe(true)
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false, reason: 'meeting' })
    expect(t.official.visible).toBe(false)
  })
})

describe('main layer: a page that does not work', () => {
  it('brings the official window back when a new page is not ready, and stops after the limit', async () => {
    const t = await startReady()
    t.win().rendererGone()
    expect(t.official.visible).toBe(false)
    t.clock.advance(5000)
    expect(t.official.visible).toBe(true)
    expect(t.windows).toHaveLength(3)
    t.clock.advance(10_000)
    await flush()
    expect(t.logger.text).toContain('stage-failed cause=not-ready restarts=4 action=disable')
    expect(t.windows).toHaveLength(4)
    expect(t.layer.isStarted).toBe(false)
    expect(t.official.visible).toBe(true)
  })

  it('hides the official window again when a later page is ready', async () => {
    const t = await startReady()
    t.win().rendererGone()
    t.clock.advance(5000)
    expect(t.official.visible).toBe(true)
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    expect(t.win().visible).toBe(true)
    expect(t.official.visible).toBe(false)
  })

  it('takes a fault before the page is ready as a failure, at the first start too', async () => {
    const t = await setup()
    await t.layer.start()
    for (let index = 0; index < 4; index += 1)
      t.win().fromStage({ v: 1, type: 'stage.fault', message: 'cubism-core-missing' })
    await flush()
    expect(t.windows).toHaveLength(4)
    expect(t.layer.isStarted).toBe(false)
    expect(t.official.hides).toBe(0)
    expect(t.official.visible).toBe(true)
  })

  it('gives up on a first page that is never ready', async () => {
    const t = await setup()
    await t.layer.start()
    t.clock.advance(20_000)
    await flush()
    expect(t.windows).toHaveLength(4)
    expect(t.layer.isStarted).toBe(false)
    await expect(stat(t.socketPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it.each(['sheen-failed:Error', 'textures-unread:SecurityError'])('keeps a page that reports %s before it is ready', async (message) => {
    const t = await setup()
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.fault', message })
    expect(t.windows).toHaveLength(1)
    expect(t.win().closed).toBe(false)
    expect(t.logger.text).toContain(`stage-fault name=${message.split(':')[0]}`)
  })

  it('goes on after a small fault, and after a fault of a page that is ready', async () => {
    const t = await setup()
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.fault', message: 'preload-failed:Error' })
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    t.win().fromStage({ v: 1, type: 'stage.fault', message: 'page-error' })
    expect(t.windows).toHaveLength(1)
    expect(t.win().closed).toBe(false)
  })

  it.each(['pose-failed', 'turn-failed', 'texture-decode-failed', 'gesture-failed', 'drawn-face-failed', 'hair-paint-failed', 'hair-paint-unread', 'hair-paint-unfit', 'refine-failed', 'air-failed'])('keeps only the fixed stage code %s', async (name) => {
    const t = await startReady()
    t.win().fromStage({ v: 1, type: 'stage.fault', message: name + ':EXAMPLE-private' })
    expect(t.logger.lines).toContain('[natsume] stage-fault name=' + name)
    expect(t.logger.text).not.toContain('EXAMPLE-private')
  })

  it('writes the name of a known fault to the log', async () => {
    const t = await setup()
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.fault', message: 'cubism-core-missing' })
    expect(t.logger.lines).toContain('[natsume] stage-fault name=cubism-core-missing')
  })

  it('answers that a command is not ok while no page is ready, and keeps what it asked for', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    t.win().rendererGone()
    expect(await sendCommand(t.socketPath, { v: 1, type: 'show' })).toEqual([{ v: 1, ok: false, reason: 'not-ready' }])
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    expect(t.win().visible).toBe(true)
    expect(await sendCommand(t.socketPath, { v: 1, type: 'show' })).toEqual([{ v: 1, ok: true }])
  })

  it('lets go of her in the body when the page of a held body is gone', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    t.win().rendererGone()
    expect(t.children[0]?.sent.slice(-2)).toEqual([
      { v: 1, type: 'body.home', windowX: t.win().bounds.x, windowY: t.win().bounds.y },
      { v: 1, type: 'body.configure', tickHz: 5 },
    ])
  })
})

// ---------------------------------------------------------------------------
// More than one display
// ---------------------------------------------------------------------------

const SECOND: Rect = { x: 1440, y: 0, width: 1920, height: 1080 }
/** A screen with room for the size 2. */
const TALL: Rect = { ...WORK_AREA, height: 1440 }

describe('main layer: more than one display', () => {
  it('tells the body the work areas of all displays', async () => {
    const t = await startReady({ body: true, screens: [WORK_AREA, SECOND] })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(t.children[0]?.sent.at(-1)).toMatchObject({ type: 'body.world', workArea: WORK_AREA, workAreas: [WORK_AREA, SECOND] })
  })

  it('starts on the display of the kept place on the Dock', async () => {
    const t = await startReady({ screens: [WORK_AREA, SECOND], placement: true, placementText: '{"v":1,"scale":1,"dockX":1800}' })
    expect(t.windows[0]?.bounds).toEqual(dockBounds(SECOND, 1, 1800))
  })

  it.each([-900, 900])('restores the same Dock position on a stacked display at y=%i', async (y) => {
    const other = { ...WORK_AREA, y }
    const screens = [WORK_AREA, other]
    const t = await startReady({ body: true, placement: true, screens })
    const placed = dockBounds(other, 1, 540)
    t.children[0]?.events.onMessage({ ...dockFrame(1, placed.x), y: placed.y })
    waitForPlacement(t, 2)
    const placementText = t.writes.at(-1)?.text
    const restarted = await startReady({ screens, placement: true, placementText })
    expect(restarted.win().bounds).toEqual(placed)

    const unplugged = await startReady({ screens: [WORK_AREA], placement: true, placementText })
    expect(unplugged.win().bounds).toEqual(dockBounds(WORK_AREA, 1, 540))
  })

  it('saves a move between stacked displays even when the left side stays put', async () => {
    const upper = { ...WORK_AREA, y: -900 }
    const screens = [WORK_AREA, upper]
    const t = await startReady({ body: true, placement: true, screens })
    const placed = dockBounds(upper, 1, 540)
    t.children[0]?.events.onMessage(dockFrame(1, placed.x))
    waitForPlacement(t, 2)
    t.children[0]?.events.onMessage({ ...dockFrame(3, placed.x), y: placed.y })
    expect(t.win().bounds).toEqual(placed)
    waitForPlacement(t, 4)
    expect(t.writes).toHaveLength(2)
    const restarted = await startReady({ screens, placement: true, placementText: t.writes[1]?.text })
    expect(restarted.win().bounds).toEqual(placed)
  })

  it('starts on the primary display for a legacy tie and keeps the new display across a resize', async () => {
    const upper = { ...WORK_AREA, y: -900 }
    const screens = [WORK_AREA, upper]
    const t = await startReady({ screens, body: true, placement: true, placementText: '{"v":1,"scale":1,"dockX":1080}' })
    expect(t.win().bounds).toEqual(dockBounds(WORK_AREA, 1, 1080))
    const placed = dockBounds(upper, 1, 1080)
    t.children[0]?.events.onMessage({ ...dockFrame(1, placed.x), y: placed.y })
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    waitForPlacement(t, 2)
    const restarted = await startReady({ screens, placement: true, placementText: t.writes.at(-1)?.text })
    expect(restarted.win().bounds).toEqual(dockBounds(upper, 1.5, 900))
  })

  it.each([false, true])('keeps the last Dock center when doubling the size before another Dock frame (seated: %s)', async (seated) => {
    const upper = { ...TALL, y: -1440 }
    const screens = [TALL, upper]
    const t = await startReady({ screens, body: true, placement: true })
    const placed = dockBounds(upper, 1, 1080)
    t.children[0]?.events.onMessage({ ...dockFrame(1, placed.x), y: placed.y })
    waitForPlacement(t, 2)
    expect(t.writes).toHaveLength(1)
    if (seated) {
      t.children[0]?.events.onMessage(sitFrame(3, false))
      expect(t.win().bounds).toMatchObject({ x: 300, y: 100 })
    }
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 2 })
    waitForPlacement(t, 4)
    expect(t.writes).toHaveLength(2)
    const placementText = t.writes[1]!.text
    const restarted = await startReady({ screens, placement: true, placementText })
    // The old center is 1260. At twice the width the right edge needs clamping.
    expect(restarted.win().bounds).toEqual(dockBounds(upper, 2, 720))
    expect(JSON.parse(placementText)).toEqual({ v: 1, scale: 2, dockX: 900, dockY: -260 })
    const unplugged = await startReady({ screens: [TALL], placement: true, placementText })
    expect(unplugged.win().bounds).toEqual(dockBounds(TALL, 2, 720))
  })

  it('keeps a legacy Dock center on the left display across a resize without inventing a height', async () => {
    const left = { ...TALL, x: -1440 }
    const screens = [TALL, left]
    const t = await startReady({ screens, placement: true, placementText: '{"v":1,"scale":1,"dockX":-360}' })
    expect(t.win().bounds).toEqual(dockBounds(left, 1, -360))
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 2 })
    await t.layer.dispose()
    const placementText = t.writes.at(-1)!.text
    const restarted = await startReady({ screens, placement: true, placementText })
    expect(restarted.win().bounds).toEqual(dockBounds(left, 2, -720))
    expect(JSON.parse(placementText)).toEqual({ v: 1, scale: 2, dockX: -540 })
  })

  it.each([640, -300])('finds the display on the left with a current or stale dockY of %i', async (dockY) => {
    const left = { ...WORK_AREA, x: -1440 }
    const placementText = JSON.stringify({ v: 1, scale: 1, dockX: -900, dockY })
    const t = await startReady({ screens: [WORK_AREA, left], placement: true, placementText })
    expect(t.win().bounds).toEqual(dockBounds(left, 1, -900))
  })

  it('puts the window on the Dock edge of its display after the body restarted', async () => {
    const t = await startReady({ body: true, screens: [WORK_AREA, SECOND] })
    t.win().setBounds({ ...HOME, x: 2000, y: 100 })
    t.children[0]?.events.onExit('1')
    t.clock.advance(200)
    expect(t.win().bounds).toEqual(homeBounds(SECOND, 1))
  })
})

// ---------------------------------------------------------------------------
// The drag: the speed, the glide, the sway, and the release
// ---------------------------------------------------------------------------

describe('main layer: the times of the pointer', () => {
  const release = (t: Fixture) => t.children[0]?.sent.find(message => message.type === 'body.release') as Extract<BodyInbound, { type: 'body.release' }>

  it('takes the speed from the times of the events, also when the messages arrive together', async () => {
    const t = await startReady({ body: true })
    const at = (index: number) => ({ x: HOME.x + 20 * index, y: HOME.y + 100, t: 5000 + 16 * index })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', ...at(0) })
    // Ten moves of 20 points in 16 ms each were waiting. They arrive in one millisecond.
    t.clock.advance(1)
    for (let index = 1; index <= 10; index += 1)
      t.win().fromStage({ v: 1, type: 'drag', phase: 'move', ...at(index) })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', ...at(10) })
    expect(release(t).vx).toBeCloseTo(1250, 0)
  })

  it('does not count a time that goes back or that is far ahead', async () => {
    for (const bad of [10, 9_000_000]) {
      const t = await startReady({ body: true })
      t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x, y: HOME.y, t: 5000 })
      t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 20, y: HOME.y, t: 5016 })
      t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 900, y: HOME.y, t: bad })
      // The window goes with the pointer all the same.
      expect(t.win().bounds.x).toBe(HOME.x + 900)
      t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 40, y: HOME.y, t: 5032 })
      t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: HOME.x + 60, y: HOME.y, t: 5048 })
      expect(release(t).vx, `${bad}`).toBeCloseTo(1250, 0)
    }
  })

  it('glides to the grip point under a pointer that does not move', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE, grip: { x: 180, y: 280 } })
    const press = { x: HOME.x + 100, y: HOME.y + 400 }
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', ...press })
    t.clock.advance(160)
    expect(t.win().bounds).toEqual({ ...HOME, x: press.x - 180, y: press.y - 280 })
    // The body process hears of the new place of the window.
    expect(t.children[0]?.sent.at(-1)).toMatchObject({ type: 'body.drag', windowX: press.x - 180, windowY: press.y - 280 })
  })

  it('tells the stage a speed of zero when the pointer stops', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x, y: HOME.y })
    t.clock.advance(40)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 40, y: HOME.y })
    expect(motions(t).at(-1)?.vx).toBeGreaterThan(0)
    t.clock.advance(100)
    expect(motions(t).at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'held', vx: 0, vy: 0 })
  })

  it('sends the pointer of the release with it', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x, y: HOME.y })
    t.clock.advance(4)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: HOME.x + 25, y: HOME.y + 1 })
    expect(release(t)).toMatchObject({ x: HOME.x + 25, y: HOME.y + 1 })
  })
})

// ---------------------------------------------------------------------------
// Stop: the kept place, the quit listener, and the control socket
// ---------------------------------------------------------------------------

describe('main layer: what a stop leaves behind', () => {
  it('writes no kept place when its window did not open, however often it stops', async () => {
    for (let round = 0; round < 2; round += 1) {
      const t = await setup({ failWindow: true, placement: true, placementText: '{"v":1,"scale":1.75,"dockX":123}' })
      await t.layer.start()
      await t.layer.dispose()
      expect(t.writes).toEqual([])
    }
  })

  it('keeps the session guard while it runs, and logs only the reason of an install', async () => {
    const t = await setup()
    const stopGuard = vi.fn()
    t.deps.guardOfficialSession = (report) => {
      report('installed')
      report('no-store')
      return stopGuard
    }
    expect(await t.layer.start()).toEqual({ started: true })
    expect(t.logger.lines.filter(line => line.includes('session-guard'))).toEqual([
      expect.stringContaining('installed'),
      expect.stringContaining('no-store'),
    ])
    expect(stopGuard).not.toHaveBeenCalled()
    await t.layer.dispose()
    expect(stopGuard).toHaveBeenCalledOnce()
  })

  describe('the self-check of the official app', () => {
    const probe = (mainId: number, over: Partial<NonNullable<MainLayerDeps['officialProbe']>> = {}): NonNullable<MainLayerDeps['officialProbe']> => ({
      mainWindow: () => ({ id: mainId, visible: true }),
      chatStores: async () => 'ok',
      voice: async () => 'off',
      chatMode: async () => 'floating',
      chatWindow: async () => 'ok',
      ...over,
    })
    const mismatches = (lines: readonly string[]) => lines.filter(line => line.includes('airi-check'))

    async function started(over: NonNullable<MainLayerDeps['officialProbe']>, options: SetupOptions = {}) {
      const t = await setup(options)
      t.deps.officialProbe = over
      await t.layer.start()
      t.win().fromStage({ v: 1, type: 'stage.ready' })
      return t
    }

    it('says nothing when the hidden window is the one of the main page', async () => {
      const t = await started(probe(500))
      t.clock.advance(1000)
      expect(t.official.visible).toBe(false)
      expect(mismatches(t.logger.lines)).toEqual([])
      await t.layer.dispose()
    })

    it('reports only the character window when another window was hidden', async () => {
      const t = await started(probe(501))
      t.clock.advance(1000)
      expect(mismatches(t.logger.lines)).toEqual(['[natsume] airi-check item=character-window state=mismatch affects=single-natsume'])
      await t.layer.dispose()
    })

    it('reports the character window when a main window is shown and none is found to hide', async () => {
      const t = await started(probe(500), { officialWindows: false })
      t.clock.advance(8999)
      expect(mismatches(t.logger.lines)).toEqual([])
      t.clock.advance(1)
      t.clock.advance(5000)
      expect(mismatches(t.logger.lines)).toEqual(['[natsume] airi-check item=character-window state=mismatch affects=single-natsume'])
      await t.layer.dispose()
    })

    it('says nothing about the character window while the main window is not shown', async () => {
      const t = await started(probe(500, { mainWindow: () => ({ id: 500, visible: false }) }), { officialWindows: false })
      t.clock.advance(20_000)
      expect(mismatches(t.logger.lines)).toEqual([])
      await t.layer.dispose()
    })

    it('reads again when the settings window is asked for', async () => {
      const voice = vi.fn(async () => 'off' as const)
      const t = await started(probe(500, { voice }))
      expect(voice).not.toHaveBeenCalled()
      await sendCommand(t.socketPath, { v: 1, type: 'open-settings' })
      await vi.waitFor(() => expect(voice).toHaveBeenCalled())
      await t.layer.dispose()
    })

    it('runs after the session guard, and looks at the chat window after an open', async () => {
      const chatStores = vi.fn(async () => 'ok' as const)
      const chatWindow = vi.fn(async () => 'ok' as const)
      const t = await setup()
      t.deps.officialProbe = probe(500, { chatStores, chatWindow })
      t.deps.guardOfficialSession = (report) => {
        report('installed')
        return () => {}
      }
      t.deps.openOfficialChat = async () => true
      await t.layer.start()
      t.win().fromStage({ v: 1, type: 'stage.ready' })
      await vi.waitFor(() => expect(chatStores).toHaveBeenCalled())
      await sendCommand(t.socketPath, { v: 1, type: 'open-chat' })
      await vi.waitFor(() => expect(chatWindow).toHaveBeenCalledWith('floating'))
      await t.layer.dispose()
    })
  })

  it('opens the official chat on the open-chat command', async () => {
    const t = await setup()
    const openChat = vi.fn(async () => true)
    t.deps.openOfficialChat = openChat
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    expect(await sendCommand(t.socketPath, { v: 1, type: 'open-chat' })).toEqual([{ v: 1, ok: true }])
    expect(openChat).toHaveBeenCalledOnce()
  })

  it('answers the state question with the state of the official chat, and unknown without a reader', async () => {
    const t = await setup()
    await t.layer.start()
    expect(await sendCommand(t.socketPath, { v: 1, type: 'airi-state' })).toEqual([{ v: 1, ok: true, state: 'unknown' }])
    t.deps.readOfficialChatState = async () => 'no-session'
    expect(await sendCommand(t.socketPath, { v: 1, type: 'airi-state' })).toEqual([{ v: 1, ok: true, state: 'no-session' }])
  })

  it('answers the falls question with the latest 20 reasons of the body frames, oldest first', async () => {
    const t = await startReady({ body: true })
    expect(await sendCommand(t.socketPath, { v: 1, type: 'falls' })).toEqual([{ v: 1, ok: true, falls: [] }])
    for (let seq = 1; seq <= 22; seq += 1) {
      const fell = seq === 1 ? 'closed' : seq === 22 ? 'covered' : 'game'
      t.children[0]?.events.onMessage({ v: 1, type: 'body.frame', seq, x: 60, y: 80, standingOn: { kind: 'air' }, events: ['left-window'], fell })
    }
    const [reply] = await sendCommand(t.socketPath, { v: 1, type: 'falls' }) as Array<{ falls: Array<{ at: string, reason: string }> }>
    expect(reply?.falls).toHaveLength(20)
    expect(reply?.falls.at(-1)?.reason).toBe('covered')
    expect(reply?.falls.some(fall => fall.reason === 'closed')).toBe(false)
    expect(Number.isNaN(Date.parse(reply?.falls[0]?.at ?? ''))).toBe(false)
    expect(Object.keys(reply?.falls[0] ?? {}).sort()).toEqual(['at', 'reason'])
  })

  it('starts all the same when the session guard cannot start', async () => {
    const t = await setup()
    t.deps.guardOfficialSession = () => {
      throw new Error('no page')
    }
    expect(await t.layer.start()).toEqual({ started: true })
  })

  it('leaves no listener for the quit of the app', async () => {
    const t = await startReady()
    expect(t.quitListeners.size).toBe(1)
    await t.layer.dispose()
    expect(t.quitListeners.size).toBe(0)
  })

  it('ends a stop only when a socket that was still being opened is closed', async () => {
    let finishOpening = () => {}
    let listening = () => {}
    const held = new Promise<void>((resolve) => { finishOpening = resolve })
    const open = new Promise<void>((resolve) => { listening = resolve })
    // The socket listens, and the last step of the opening takes long.
    const slow = async (options: Parameters<typeof openControlSocket>[0]): Promise<ControlSocketStart> => {
      const result = await openControlSocket(options)
      listening()
      await held
      return result
    }
    const t = await setup({ openControl: slow })
    const starting = t.layer.start()
    await open
    let stopped = 0
    const stops = [t.layer.dispose(), t.layer.dispose()].map(stop => stop.then(() => { stopped += 1 }))
    await flush()
    expect(stopped).toBe(0)
    finishOpening()
    await Promise.all([starting, ...stops])

    // A layer that starts now gets the control socket.
    const next = new MainLayer({ ...t.deps, openControl: undefined })
    cleanups.push(() => next.dispose())
    await next.start()
    expect(t.logger.text).not.toContain('control-socket-in-use')
    expect(await sendCommand(t.socketPath, { v: 1, type: 'hide' })).toHaveLength(1)
  })
})

// The order on a real machine: the renderer dies, `body.home` goes to the body while the new page is not ready and
// has told no figure, then the page tells its figure, and then it says that it is ready.
describe('main layer: the page of the stage dies while she is off the ground', () => {
  const SCREEN: Rect = { x: 0, y: 37, width: 1440, height: 863 }
  const options: SetupOptions = { body: true, placement: true, placementText: '{"v":1,"scale":0.75,"dockX":1000}', screens: [SCREEN] }
  const sent = (t: Fixture) => t.children[0]?.sent ?? []
  const ofType = (t: Fixture, type: string) => sent(t).filter(message => message.type === type)

  /** The new page: it tells its figure, then it says that it is ready. */
  function pageLoads(t: Fixture): void {
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    t.win().fromStage({ v: 1, type: 'stage.ready' })
  }

  it('closes the held window, opens the new one on the Dock below it, and lets the body agree before and after the page is ready', async () => {
    const t = await startReady(options)
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    const start = t.win().bounds
    const press = { x: start.x + 137, y: start.y + 200 }
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', ...press })
    t.clock.advance(20)
    // The window is now at 1038, 340.
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: 1038 + 137, y: 340 + 200 })
    expect(t.win().bounds).toMatchObject({ x: 1038, y: 340 })
    const before = sent(t).length
    const old = t.win()
    old.rendererGone()
    expect(old.closed).toBe(true)
    const placed = { x: 1038, y: 900 - start.height, width: start.width, height: start.height }
    expect(t.win()).not.toBe(old)
    expect(t.win().bounds).toEqual(placed)
    expect(sent(t).slice(before)).toContainEqual({ v: 1, type: 'body.home', windowX: placed.x, windowY: placed.y })
    expect(sent(t).slice(before).map(message => message.type)).not.toContain('body.world')

    const beforeLoad = sent(t).length
    // The old pointer's release cannot arrive after the renderer dies. The body's first home frame
    // may arrive before the replacement page is ready, so the page needs an explicit pose.
    t.children[0]?.events.onMessage({ ...dockFrame(1, placed.x, ['landed']), y: placed.y })
    pageLoads(t)
    const after = sent(t).slice(beforeLoad)
    expect(after.map(message => message.type).filter(type => type === 'body.world' || type === 'body.home')).toEqual(['body.world', 'body.home'])
    expect(after.find(message => message.type === 'body.world')).toMatchObject({ windowX: placed.x, windowY: placed.y })
    expect(after.find(message => message.type === 'body.home')).toMatchObject({ windowX: placed.x, windowY: placed.y })
    expect(t.win().bounds).toEqual(placed)
    expect(t.win().toStage.filter(message => message.type === 'motion.set')).toEqual([
      { v: 1, type: 'motion.set', state: 'standing' },
    ])

    // She can be picked up again at once.
    const grabs = ofType(t, 'body.grab').length
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: placed.x + 137, y: placed.y + 200 })
    expect(ofType(t, 'body.grab')).toHaveLength(grabs + 1)
    expect(ofType(t, 'body.grab').at(-1)).toMatchObject({ windowX: placed.x, windowY: placed.y })
    expect(t.win().toStage.at(-1)).toEqual({ v: 1, type: 'motion.set', state: 'held' })
  })

  for (const [what, frame] of [['sitting', sitFrame(1, false)], ['in the air', airFrame(1)]] as const) {
    it(`brings her to the Dock below the old place when she is ${what}`, async () => {
      const t = await startReady(options)
      t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
      t.children[0]?.events.onMessage(frame)
      const old = t.win().bounds
      t.win().rendererGone()
      expect(t.win().bounds).toEqual({ ...old, y: 900 - old.height })
      expect(sent(t).at(-2)).toEqual({ v: 1, type: 'body.home', windowX: old.x, windowY: 900 - old.height })
      pageLoads(t)
      expect(ofType(t, 'body.home').at(-1)).toEqual({ v: 1, type: 'body.home', windowX: old.x, windowY: 900 - old.height })
    })
  }

  it('keeps the place when she stands, and sends no home', async () => {
    const t = await startReady(options)
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    t.children[0]?.events.onMessage(dockFrame(1, 500, ['landed']))
    const old = t.win().bounds
    t.win().rendererGone()
    pageLoads(t)
    expect(t.win().bounds).toEqual(old)
    expect(ofType(t, 'body.home')).toHaveLength(0)
  })
})

describe('main layer: the work of one move of a drag', () => {
  it('does not read the window back to move it, and does not set the same place twice', async () => {
    const t = await startReady({ body: true })
    const x = HOME.x + 40
    const y = HOME.y + 100
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x, y })
    t.clock.advance(20)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: x + 10, y })
    const window = t.win()
    let reads = 0
    let sets = 0
    const { getBounds, setBounds } = window
    window.getBounds = () => {
      reads += 1
      return getBounds()
    }
    window.setBounds = (bounds) => {
      sets += 1
      setBounds(bounds)
    }
    // Within 16 ms of the last report to the body, a move is only the window.
    t.clock.advance(4)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: x + 20, y })
    t.clock.advance(4)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: x + 20, y })
    expect({ reads, sets }).toEqual({ reads: 0, sets: 1 })
  })

  it('names the type of the message of a slow call, and nothing of its content', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    t.win().setBounds = () => {
      t.clock.block(9)
    }
    t.clock.advance(20)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 50, y: HOME.y + 100 })
    expect(t.logger.text).toContain('slow-callback name=stage-message type=drag.move ms=9 budgetMs=5')
  })
})

describe('main layer: faces and actions (PRO-1159)', () => {
  const performed = (t: Fixture) => t.win().toStage.filter(message => ['expression.set', 'action.play', 'perform.stop', 'gaze.set', 'symbol.show'].includes(String(message.type)))
  const act = (t: Fixture, name: string) => sendCommand(t.socketPath, { v: 1, type: 'act', name })

  it('does one face, one action, or one trigger for `act`, and refuses a name that is not on the list', async () => {
    const t = await startReady()
    expect(await act(t, 'face.smug')).toEqual([{ v: 1, ok: true }])
    await act(t, 'action.stretch')
    t.clock.advance(5000)
    await act(t, 'success')
    expect(performed(t)).toEqual([
      { v: 1, type: 'expression.set', name: 'smug' },
      { v: 1, type: 'action.play', name: 'stretch' },
      { v: 1, type: 'expression.set', name: 'smile' },
      { v: 1, type: 'action.play', name: 'nod' },
    ])
    expect(await act(t, 'face.nothing')).toEqual([{ v: 1, ok: false, reason: 'invalid' }])
  })

  it.each(['game', 'meeting', 'dnd'])('does nothing while quiet for %s, and ends what runs', async (reason) => {
    const t = await startReady({ body: true, idle: true })
    await act(t, 'action.sway')
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason })
    expect(performed(t).at(-1)).toEqual({ v: 1, type: 'perform.stop' })
    const count = performed(t).length
    await act(t, 'success')
    await act(t, 'face.angry')
    await sendCommand(t.socketPath, { v: 1, type: 'react', name: 'smile' })
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'head' })
    t.clock.advance(600_000)
    expect(performed(t)).toHaveLength(count)
  })

  it('blinks and moves by itself in the idle time, at the idle frame rate', async () => {
    const t = await startReady({ idle: true })
    t.clock.advance(60_000)
    const actions = performed(t).filter(message => message.type === 'action.play')
    expect(actions.length).toBeGreaterThan(5)
    for (const message of actions)
      expect(message.idle).toBe(true)
  })

  it('keeps desktop events away while she is held', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    expect(performed(t)).toEqual([{ v: 1, type: 'expression.set', name: 'startled', holdMs: 60_000 }])
    await act(t, 'success')
    expect(performed(t)).toHaveLength(1)
  })

  it('is startled once when the window under her is gone, with or without a line, and angry when it shook her off', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(airFrame(1, { events: ['left-window'] }))
    t.children[0]?.events.onMessage(airFrame(2, { events: ['say-close'] }))
    expect(performed(t)).toEqual([
      { v: 1, type: 'expression.set', name: 'surprised' },
      { v: 1, type: 'action.play', name: 'flinch' },
    ])
    // Short, so the body process that sends no heartbeat here is not started again.
    t.clock.advance(500)
    t.children[0]?.events.onMessage(airFrame(3, { events: ['pushed', 'left-window'] }))
    expect(performed(t).slice(2)).toEqual([
      { v: 1, type: 'expression.set', name: 'angry' },
      { v: 1, type: 'action.play', name: 'shake' },
    ])
  })

  it('winces when the body reports a hit on a side', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(airFrame(1, { impact: { kind: 'wall', vx: 900, vy: 100 } }))
    expect(performed(t)).toEqual([
      { v: 1, type: 'expression.set', name: 'brace', holdMs: 700, symbols: false },
      { v: 1, type: 'symbol.show', name: 'stars' },
    ])
  })

  it.each(['game', 'meeting', 'dnd'])('tells the stage that she is calm while quiet for %s, so it adds nothing to a throw', async (reason) => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason })
    t.children[0]?.events.onMessage(airFrame(1))
    expect(motions(t).at(-1)).toMatchObject({ state: 'air', calm: true })
  })

  it('does not take a move to the Dock as a fall', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(dockFrame(1, 60, ['left-window']))
    expect(performed(t)).toEqual([])
  })

  it('reacts when she comes out again and when her size changes, but not at the first show', async () => {
    const t = await startReady()
    expect(performed(t)).toEqual([])
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    await sendCommand(t.socketPath, { v: 1, type: 'show' })
    expect(performed(t).slice(-2)).toEqual([
      { v: 1, type: 'expression.set', name: 'smile' },
      { v: 1, type: 'action.play', name: 'tiptoe' },
    ])
    t.clock.advance(5000)
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    expect(performed(t).at(-1)).toEqual({ v: 1, type: 'action.play', name: 'tiptoe' })
  })

  it('does not take the face that an older Hammerspoon adapter sends back for a tap', async () => {
    const t = await startReady({ body: true })
    const client = connect(t.socketPath)
    cleanups.push(async () => { client.destroy() })
    let heard = ''
    client.on('data', (data) => { heard += String(data) })
    client.write('{"v":1,"type":"subscribe"}\n')
    await vi.waitFor(() => expect(heard).toContain('"ok":true'))
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'head' })
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'head' })
    const count = performed(t).length
    await sendCommand(t.socketPath, { v: 1, type: 'react', name: 'shy' })
    await sendCommand(t.socketPath, { v: 1, type: 'react', name: 'shy' })
    expect(performed(t)).toHaveLength(count)
    // Later, the same command is a face of its own.
    t.clock.advance(4000)
    await sendCommand(t.socketPath, { v: 1, type: 'react', name: 'shy' })
    expect(performed(t)).toHaveLength(count + 1)
  })

  it('thinks after a question, and changes the face in the middle of a long answer', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    answer(socket, '这件事我已经帮你搞定了，文件也整理好放在原来的地方。不过刚才有一步失败了，只好晚一点再试一次。你现在有空吗？')
    const faces = () => performed(t).filter(message => message.type === 'expression.set').map(message => message.name)
    expect(faces()).toEqual(['smile'])
    t.clock.advance(120_000)
    expect(faces().length).toBeGreaterThanOrEqual(3)
    expect(faces().at(-1)).toBe('thinking')
  })
})

describe('main layer: body interactions', () => {
  const open = { v: 1, type: 'menu.open', x: -25, y: 60 }
  const tap = (part: 'head' | 'body') => ({ v: 1, type: 'body.tap', part })

  function menu(t: Fixture) {
    t.win().fromStage(open)
    const result = t.children[0]!.sent.filter(message => message.type === 'body.menu-open').at(-1)
    expect(result).toMatchObject({ windowId: 4242, x: -25, y: 60 })
    return result!
  }

  function choose(t: Fixture, request: number, action?: object) {
    t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request, windowId: 4242, action })
  }

  it('forwards native right clicks and the system interval from the current window only', async () => {
    const t = await startReady({ body: true })
    const pointer = { v: 1, type: 'body.pointer', phase: 'up', x: -25, y: 60, localX: 20, localY: 40, t: 150, double: false, button: 'right', doubleClickMs: 622 }
    t.children[0]!.events.onMessage({ ...pointer, windowId: 4243 })
    expect(t.win().toStage.some(message => message.type === 'pointer.native')).toBe(false)
    t.children[0]!.events.onMessage({ ...pointer, windowId: 4242 })
    expect(t.win().toStage.at(-1)).toEqual({ ...pointer, type: 'pointer.native' })
  })

  it('uses the existing chat, size, home and hide paths and logs only the action type', async () => {
    const t = await startReady({ body: true, chatWindows: 1 })
    const chat = menu(t)
    expect(chat).toMatchObject({ scale: 1, quiet: false })
    choose(t, chat.request, { type: 'chat' })
    expect(t.chats[0]!.state.shows).toBe(1)
    choose(t, menu(t).request, { type: 'size', scale: 1.5 })
    expect(t.win().bounds.width).toBe(HOME.width * 1.5)
    const home = menu(t)
    expect(home.scale).toBe(1.5)
    choose(t, home.request, { type: 'home' })
    expect(t.win().bounds).toEqual(homeBounds(WORK_AREA, 1.5))
    choose(t, menu(t).request, { type: 'hide' })
    expect(t.win().visible).toBe(false)
    expect(t.logger.text.split('\n').filter(line => line.includes('menu-action'))).toEqual(
      ['chat', 'size', 'home', 'hide'].map(type => `[natsume] menu-action type=${type}`),
    )
  })

  it('rotates head lines, smiles without a line for a body tap and keeps the game quiet reason', async () => {
    const t = await startReady({ body: true })
    t.win().posted.length = 0
    t.win().fromStage(tap('head'))
    t.win().fromStage(tap('head'))
    t.win().fromStage(tap('body'))
    expect(t.win().toStage).toEqual([
      { v: 1, type: 'expression.set', name: 'shy' }, { v: 1, type: 'bubble.show', text: '……别闹。' },
      { v: 1, type: 'expression.set', name: 'shy' }, { v: 1, type: 'action.play', name: 'tiltRight' },
      { v: 1, type: 'bubble.show', text: '……干什么。' },
      // The third touch in a row: she enjoys it.
      { v: 1, type: 'expression.set', name: 'smile' }, { v: 1, type: 'action.play', name: 'sway' },
    ])
    choose(t, menu(t).request, { type: 'quiet' })
    expect(t.win().visible).toBe(true)
    const quiet = menu(t)
    expect(quiet.quiet).toBe(true)
    const before = t.win().posted.length
    t.win().fromStage(tap('head'))
    expect(t.win().posted).toHaveLength(before)
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, reason: 'game' })
    choose(t, quiet.request, { type: 'quiet' })
    // The game closed the menu. Neither its late action nor another right click is accepted.
    t.win().fromStage(open)
    expect(t.children[0]!.sent.filter(m => m.type === 'body.menu-open').at(-1)?.request).toBe(quiet.request)
    expect(t.children[0]!.sent).toContainEqual({ v: 1, type: 'body.input-panel', windowId: 4242, ignore: true })
    const count = t.win().posted.length
    t.win().fromStage(tap('body'))
    expect(t.win().posted).toHaveLength(count)
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false, reason: 'game' })
    t.clock.advance(500)
    t.children[0]!.events.onMessage({ v: 1, type: 'body.heartbeat', seq: 1 })
    t.clock.advance(500)
    const after = menu(t)
    expect(after.request).toBeGreaterThan(quiet.request)
    expect(after.quiet).toBe(true)
    choose(t, after.request, { type: 'quiet' })
    t.win().fromStage(tap('body'))
    // The second tap on the body: another candidate than the first time.
    expect(t.win().toStage.slice(-2)).toEqual([
      { v: 1, type: 'expression.set', name: 'bliss' }, { v: 1, type: 'action.play', name: 'nod' },
    ])
  })

  it('rejects menu results from before a hide or renderer replacement and blocks opening in flight or during a hold', async () => {
    const t = await startReady({ body: true })
    const beforeHide = menu(t)
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    await sendCommand(t.socketPath, { v: 1, type: 'show' })
    choose(t, beforeHide.request, { type: 'hide' })
    expect(t.win().visible).toBe(true)
    const beforeCrash = menu(t)
    t.win().rendererGone()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    choose(t, beforeCrash.request, { type: 'hide' })
    expect(t.win().visible).toBe(true)
    const child = t.children[0]!
    const count = () => child.sent.filter(message => message.type === 'body.menu-open').length
    const before = count()
    child.events.onMessage({ v: 1, type: 'body.frame', seq: 1, x: 60, y: 80, standingOn: { kind: 'air' }, events: [] })
    t.win().fromStage(open)
    expect(count()).toBe(before)
    child.events.onMessage({ v: 1, type: 'body.frame', seq: 2, x: 60, y: 80, standingOn: { kind: 'dock' }, events: [] })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: 60, y: 80 })
    t.win().fromStage(open)
    expect(count()).toBe(before)
  })
})

describe('main layer: the sounds of Hammerspoon', () => {
  const tap = { v: 1, type: 'body.tap', part: 'head' }
  const bubbles = (t: Fixture) => t.win().toStage.filter(message => message.type === 'bubble.show')
  const speeches = (t: Fixture) => t.win().toStage.filter(message => String(message.type).startsWith('speech.'))
  const say = (t: Fixture) => sendCommand(t.socketPath, { v: 1, type: 'say', text: 'x' })
  const speak = (t: Fixture, durationMs: number) => sendCommand(t.socketPath, { v: 1, type: 'speak', durationMs })

  async function subscribe(t: Fixture) {
    const client = connect(t.socketPath)
    cleanups.push(async () => { client.destroy() })
    const state = { text: '' }
    client.on('data', (chunk) => { state.text += chunk.toString('utf8') })
    client.write('{"v":1,"type":"subscribe"}\n')
    await vi.waitFor(() => expect(state.text).toContain('"ok":true'))
    return { client, state }
  }

  it('does not show a line while she is hidden or quiet, and says why', async () => {
    const t = await startReady({ body: true })
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    expect(await say(t)).toEqual([{ v: 1, ok: false, reason: 'hidden' }])
    expect(await speak(t, 1000)).toEqual([{ v: 1, ok: false, reason: 'hidden' }])
    await sendCommand(t.socketPath, { v: 1, type: 'show' })
    // The quiet command of Raycast has no reason, the ones of Hammerspoon have one.
    for (const reason of [undefined, 'dnd', 'meeting', 'game']) {
      await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true, ...(reason ? { reason } : {}) })
      expect(await say(t), String(reason)).toEqual([{ v: 1, ok: false, reason: 'quiet' }])
      await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: false })
    }
    expect(bubbles(t)).toEqual([])
    expect(speeches(t).filter(message => message.type === 'speech.start')).toEqual([])
    expect(await say(t)).toEqual([{ v: 1, ok: true }])
    expect(bubbles(t)).toHaveLength(1)
  })

  it('does not show a line after the body menu hid her or made her quiet', async () => {
    const t = await startReady({ body: true })
    const choose = (type: 'hide' | 'quiet') => {
      t.win().fromStage({ v: 1, type: 'menu.open', x: 0, y: 0 })
      const request = t.children[0]!.sent.filter(message => message.type === 'body.menu-open').at(-1)!.request
      t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request, windowId: 4242, action: { type } })
    }
    choose('quiet')
    expect(await say(t)).toEqual([{ v: 1, ok: false, reason: 'quiet' }])
    choose('quiet')
    choose('hide')
    expect(await say(t)).toEqual([{ v: 1, ok: false, reason: 'hidden' }])
  })

  it('leaves the bubble of a tap and of a fall to the subscriber, and takes it back when that one is gone', async () => {
    const t = await startReady({ body: true })
    const { client, state } = await subscribe(t)
    t.win().posted.length = 0
    t.win().fromStage(tap)
    t.children[0]!.events.onMessage(airFrame(1, { events: ['say-close', 'say-shake'] }))
    await vi.waitFor(() => expect(state.text.split('\n').slice(1, -1)).toEqual(
      ['touch', 'fell', 'shake'].map(event => `{"v":1,"event":"${event}"}`),
    ))
    expect(bubbles(t)).toEqual([])
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'expression.set', name: 'shy' })
    // She stands again, so a tap counts.
    t.children[0]?.events.onMessage({ v: 1, type: 'body.frame', seq: 2, x: 60, y: 80, standingOn: { kind: 'dock' }, events: [] })
    client.destroy()
    await vi.waitFor(() => {
      t.win().posted.length = 0
      t.win().fromStage(tap)
      expect(bubbles(t)).toHaveLength(1)
    })
  })

  it('moves the mouth for a speak command, and stops it early or at the end', async () => {
    const t = await startReady()
    await speak(t, 2000)
    expect(speeches(t)).toEqual([{ v: 1, type: 'speech.start', durationMs: 2000 }])
    await speak(t, 0)
    expect(speeches(t).at(-1)).toEqual({ v: 1, type: 'speech.stop' })
    await speak(t, 1000)
    t.clock.advance(500)
    await speak(t, 2000)
    t.clock.advance(1999)
    expect(speeches(t).at(-1)).toEqual({ v: 1, type: 'speech.start', durationMs: 2000 })
    t.clock.advance(1)
    expect(speeches(t).at(-1)).toEqual({ v: 1, type: 'speech.stop' })
  })

  it('does not let a stop from outside, or a lost channel, close the other mouth', async () => {
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    await speak(t, 5000)
    answer(socket, '好的，我来看看。')
    const after = speeches(t).length
    await speak(t, 0)
    expect(speeches(t)).toHaveLength(after)
    await speak(t, 5000)
    const count = speeches(t).length
    socket.drop()
    expect(speeches(t)).toHaveLength(count)
  })
})

describe('main layer: her own life (PRO-1241)', () => {
  const sent = (t: Fixture, type: string) => t.win().toStage.filter(message => message.type === type)

  it('takes a talk and her words as someone being with her', async () => {
    const attend = vi.spyOn(Director.prototype, 'attend')
    cleanups.push(async () => attend.mockRestore())
    const t = await startReady({ channel: true })
    const socket = await readyChannel(t)
    for (const act of [
      () => sendCommand(t.socketPath, { v: 1, type: 'say', text: 'x' }),
      // No word of a face and nothing to say aloud is needed: the message itself counts.
      async () => answer(socket, '......'),
      async () => socket.receive({ type: 'output:gen-ai:chat:tool-call', data: {} }),
    ]) {
      attend.mockClear()
      await act()
      expect(attend).toHaveBeenCalled()
    }
  })

  it('takes a tap on the face as one on the head, and one on the skirt as not', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'face' })
    expect(sent(t, 'bubble.show')).toHaveLength(1)
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'skirt' })
    expect(sent(t, 'bubble.show')).toHaveLength(1)
    expect(sent(t, 'expression.set')).toHaveLength(2)
  })

  it('looks down when the body tells that the window under her is gone', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(sitFrame(1, false, { events: ['ledge-gone'] }))
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'action.play', name: 'lookDown' })
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'gaze.set', x: 0, y: -1, durationMs: 900 })
  })

  it('turns to a pointer that stays, also while the body tells of a full-screen window (PRO-1368)', async () => {
    for (const fullscreen of [false, true]) {
      const t = await startReady({ body: true, idle: true })
      t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE, chin: 200 })
      if (fullscreen)
        t.children[0]?.events.onMessage({ ...dockFrame(1, HOME.x), y: HOME.y, fullscreen: true })
      const head = { x: t.win().bounds.x + FIGURE.x + FIGURE.width / 2, y: t.win().bounds.y + (FIGURE.y + 200) / 2 }
      t.cursor.x = head.x + 250
      t.cursor.y = head.y
      // With heartbeats, or the body process would be started again and forget the full screen.
      for (let seq = 2; seq < 10; seq += 1) {
        t.clock.advance(500)
        t.children[0]?.events.onMessage({ v: 1, type: 'body.heartbeat', seq })
      }
      expect(sent(t, 'gaze.set').length).toBeGreaterThan(0)
      expect(sent(t, 'facing.set')).toEqual([{ v: 1, type: 'facing.set', degrees: 45 }])
    }
  })

  /** A body that lives on: without heartbeats it is started again, and the full screen is forgotten. */
  function fullScreenBody(t: Fixture) {
    let seq = 0
    return {
      screen: (fullscreen: boolean): void => t.children[0]?.events.onMessage({ ...dockFrame(++seq, HOME.x), y: HOME.y, ...(fullscreen ? { fullscreen } : {}) }),
      run: (ms: number): void => {
        for (let done = 0; done < ms; done += 500) {
          t.clock.advance(500)
          t.children[0]?.events.onMessage({ v: 1, type: 'body.heartbeat', seq: ++seq })
        }
      },
    }
  }

  it('starts a scene of her own in full screen (PRO-1368)', async () => {
    const t = await startReady({ body: true, idle: true })
    const body = fullScreenBody(t)
    body.screen(true)
    body.run(SCENE_MIN_GAP_MS + 10_000)
    // A face of the idle time: only her own scenes show one here.
    expect(sent(t, 'expression.set').filter(message => 'idle' in message)).not.toEqual([])
  })

  it('squats in full screen, and goes on with it as the full screen comes and goes (PRO-1368)', async () => {
    const t = await startReady({ body: true, idle: true, idleState: { seconds: CROUCH_STILL_MS / 1000 + 10, locked: false } })
    const body = fullScreenBody(t)
    body.screen(true)
    body.run(2000)
    expect(sent(t, 'action.play')).toContainEqual(expect.objectContaining({ name: 'crouchWatch' }))
    for (const fullscreen of [false, true]) {
      body.screen(fullscreen)
      body.run(1000)
    }
    expect(sent(t, 'action.end')).toEqual([])
  })

  it('starts awake after an unlock, once she is home, and takes the greeting in', async () => {
    const idleState = { seconds: 0, locked: false }
    const t = await startReady({ body: true, idle: true, idleState })
    let seq = 1
    const run = (ms: number) => {
      for (let at = 0; at < ms; at += 500) {
        t.clock.advance(500)
        t.children[0]?.events.onMessage({ v: 1, type: 'body.heartbeat', seq: seq++ })
      }
    }
    // She sits on a window when you leave.
    t.children[0]?.events.onMessage(sitFrame(seq++, false))
    Object.assign(idleState, { seconds: 400, locked: true })
    run(2000)
    Object.assign(idleState, { seconds: 0, locked: false })
    const before = sent(t, 'expression.set').length
    t.systemCallbacks[0]?.('unlock')
    await sendCommand(t.socketPath, { v: 1, type: 'act', name: 'greet' })
    // The body takes longer than usual to bring her home.
    run(1000)
    t.children[0]?.events.onMessage({ ...dockFrame(seq++, HOME.x), y: HOME.y, events: ['landed'] })
    run(2000)
    const after = sent(t, 'expression.set').slice(before).map(message => message.name)
    expect(after.filter(name => name === 'startled')).toHaveLength(1)
  })

  it('makes a desktop event that comes again smaller', async () => {
    const t = await startReady()
    await sendCommand(t.socketPath, { v: 1, type: 'act', name: 'screenshot' })
    const first = sent(t, 'expression.set').length
    t.clock.advance(5000)
    await sendCommand(t.socketPath, { v: 1, type: 'act', name: 'screenshot' })
    expect(first).toBe(1)
    expect(sent(t, 'expression.set')).toHaveLength(1)
  })
})

describe('her voice', () => {
  async function voiced(moved: string | undefined, options: SetupOptions = {}) {
    const t = await setup({ ...options, moved })
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    t.voices[0]?.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const send = async (command: object) => JSON.parse((await talk(t.socketPath, `${JSON.stringify({ v: 1, ...command })}\n`, 1))[0] ?? '{}') as Record<string, unknown>
    const bubbles = () => t.win().toStage.filter(message => message.type === 'bubble.show').map(message => message.text)
    const said = () => t.voices.at(-1)?.sent.filter(message => message.type === 'voice.say') ?? []
    return { ...t, send, bubbles, said }
  }

  it('has no voice when that part does not run', async () => {
    const t = await voiced(undefined)
    expect(t.voices).toHaveLength(0)
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: [] })
    expect(await t.send({ type: 'voice-stop' })).toEqual({ v: 1, ok: false, reason: 'not-ready' })
  })

  it('tells what it took over, and says a `line`; `say` stays a bubble', async () => {
    const t = await voiced('voice\n')
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice'] })
    await t.send({ type: 'say', text: '只是气泡' })
    await t.send({ type: 'line', id: 3, text: '到点了' })
    expect(t.bubbles()).toEqual(['只是气泡', '到点了'])
    expect(t.said()).toMatchObject([{ text: '到点了' }])
  })

  it('puts a finger to her lips when you mute her voice, and not for what was so already (PRO-1258)', async () => {
    const t = await voiced('voice\n')
    const shushes = () => t.win().toStage.filter(message => message.type === 'action.play' && message.name === 'shush').length
    const gate = (muted: boolean) => t.send({ type: 'voice-gate', muted, listening: false, meeting: false })
    await gate(true)
    expect(shushes()).toBe(0)
    await gate(false)
    await gate(true)
    expect(shushes()).toBe(1)
    await gate(true)
    expect(shushes()).toBe(1)
    await gate(false)
    await t.send({ type: 'quiet', on: true, reason: 'game' })
    await gate(true)
    expect(shushes()).toBe(1)
  })

  describe.each(['hide', 'menu', 'dnd'])('stopping a prompt on %s', (mode) => {
    it.each(['waiting', 'playing', 'finished'])('interrupts only unfinished audio (%s)', async (phase) => {
      const t = await voiced('voice\napp-open\nmeeting\n', { body: true })
      const body = t.children[0]!
      const child = t.voices[0]!
      const toggle = async (on: boolean) => {
        if (mode === 'hide')
          await t.send({ type: on ? 'hide' : 'show' })
        else if (mode === 'dnd')
          t.desks[0]!.events.onMessage({ v: 1, type: 'desk.quiet', reason: 'dnd', on })
        else {
          t.win().fromStage({ v: 1, type: 'menu.open', x: 0, y: 0 })
          const menu = body.sent.filter(message => message.type === 'body.menu-open').at(-1)!
          body.events.onMessage({ v: 1, type: 'body.menu-result', request: menu.request, windowId: 4242, action: { type: 'quiet' } })
        }
      }
      let release!: (ok: boolean) => void
      const sound = new Promise<boolean>(resolve => (release = resolve))
      const fish = vi.fn((_text: string) => sound)
      const synth = new Synth({ cacheDir: 'cache', engine: () => 'fish', exists: async () => false, fish, sovits: async () => false })
      const kill = vi.fn()
      let finish!: () => void
      const spawn = vi.fn(() => ({
        onLine: (send: (s: string) => void) => send('started 3 builtin'),
        onExit: (exit: (code: number) => void) => (finish = () => exit(0)),
        kill,
      }))
      const replies: string[] = []
      const voice = new Voice({
        japanese: new Japanese({ vary: () => false }), synth, player: new Player(spawn, t.clock), clock: t.clock,
        send: (event) => {
          replies.push(event.type)
          child.events.onMessage(event)
        },
      })
      const open = () => {
        body.events.onMessage({ v: 1, type: 'body.app-opened', name: 'Safari' })
        const line = t.said().at(-1)!
        return voice.say(line.id, line.text, line.japanese)
      }
      body.events.onMessage({ v: 1, type: 'body.app-watch', running: true })
      const pending = open()
      await flush()
      expect(fish.mock.calls[0]?.[0]).toContain('開いたよ')
      if (phase !== 'waiting') {
        release(true)
        await pending
        if (phase === 'finished')
          finish()
      }
      await toggle(true)
      for (const message of child.sent) {
        if (message.type === 'voice.stop')
          voice.stop()
      }
      expect(kill).toHaveBeenCalledTimes(phase === 'playing' ? 1 : 0)
      if (phase !== 'waiting')
        finish()
      await toggle(false)
      release(true)
      await pending
      expect(spawn).toHaveBeenCalledTimes(phase === 'waiting' ? 0 : 1)
      expect(replies).toEqual(phase === 'waiting' ? ['voice.silent'] : ['voice.started', 'voice.ended'])
      await open()
      expect(t.said()).toHaveLength(2)
      expect(t.bubbles().at(-1)).toBe('打开 Safari 了。')
      expect(replies.at(-1)).toBe('voice.started')
      finish()
      expect(replies.at(-1)).toBe('voice.ended')
    })
  })

  it('refuses a `line` while she is hidden or quiet', async () => {
    const t = await voiced('voice\n')
    await t.send({ type: 'hide' })
    expect(await t.send({ type: 'line', id: 1, text: '一' })).toMatchObject({ ok: false, reason: 'hidden' })
    await t.send({ type: 'quiet', on: true, reason: 'game' })
    expect(await t.send({ type: 'line', id: 2, text: '二' })).toMatchObject({ ok: false, reason: 'quiet' })
    expect(t.said()).toEqual([])
  })

  it('stays as she is when the voice process fails for good, and still shows a line', async () => {
    const t = await voiced('voice\n')
    for (let i = 0; i < 3; i += 1) {
      t.voices.at(-1)!.events.onExit('1')
      t.clock.advance(500)
    }
    expect(t.layer.isStarted).toBe(true)
    expect(t.official.visible).toBe(false)
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: [] })
    await t.send({ type: 'line', id: 1, text: '到点了' })
    expect(t.bubbles()).toContain('到点了')
  })

  it('asks the body to watch, says what Raycast opened, and logs no name', async () => {
    const t = await voiced('voice\napp-open\n', { body: true })
    expect(t.children[0]!.sent).toContainEqual({ v: 1, type: 'body.app-watch', on: true })
    t.children[0]!.events.onMessage({ v: 1, type: 'body.app-watch', running: true })
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice', 'app-open'] })
    t.children[0]!.events.onMessage({ v: 1, type: 'body.app-opened', name: 'Sentinel' })
    expect(t.bubbles()).toContain('打开 Sentinel 了。')
    expect(t.said()).toHaveLength(1)
    expect(t.logger.text).not.toContain('Sentinel')
  })

  it('says nothing of an opened application while she is hidden', async () => {
    const t = await voiced('voice\napp-open\n', { body: true })
    t.children[0]!.events.onMessage({ v: 1, type: 'body.app-watch', running: true })
    await t.send({ type: 'hide' })
    t.children[0]!.events.onMessage({ v: 1, type: 'body.app-opened', name: 'Safari' })
    expect(t.said()).toEqual([])
  })

  describe('when you call Raycast (PRO-1262)', () => {
    const call = (t: Fixture) => t.children[0]!.events.onMessage({ v: 1, type: 'body.panel', x: 720, y: 300 })
    const played = (t: Fixture) => t.win().toStage.filter(message => message.type === 'action.play' && String(message.name).startsWith('curtsy')).map(message => message.name)
    const greeted = (moved: string | undefined) => voiced(moved, { body: true, summon: true })

    it('watches the panel also when the opened applications stay with Hammerspoon, curtsies, and greets', async () => {
      const t = await greeted('voice\n')
      expect(t.children[0]!.sent).toContainEqual({ v: 1, type: 'body.app-watch', on: true })
      call(t)
      expect(played(t)).toEqual(['curtsy'])
      const line = t.said()[0] as Extract<VoiceInbound, { type: 'voice.say' }>
      expect(GREETING_JAPANESE).toContain(line.japanese)
      expect(line.waitMs).toBe(GREETING_TIMES.soundWaitMs)
      expect(t.bubbles()).toEqual([line.text])
    })

    it('does not curtsy while osu! is in front, also when nothing says that a game runs', async () => {
      const t = await greeted('voice\nosu\n')
      t.desks.at(-1)!.events.onMessage({ v: 1, type: 'desk.osu', screen: 'play', move: true })
      call(t)
      expect(played(t)).toEqual([])
      expect(t.said()).toEqual([])
    })

    it('curtsies with no words when her voice stays with Hammerspoon', async () => {
      const t = await greeted(undefined)
      expect(t.children[0]!.sent).toContainEqual({ v: 1, type: 'body.app-watch', on: true })
      call(t)
      expect(played(t)).toEqual(['curtsy'])
      expect(t.bubbles()).toEqual([])
    })

    it('says the line of an opened application after the greeting, which the new line stops', async () => {
      const t = await greeted('voice\napp-open\n')
      t.children[0]!.events.onMessage({ v: 1, type: 'body.app-watch', running: true })
      call(t)
      t.children[0]!.events.onMessage({ v: 1, type: 'body.app-opened', name: 'Safari' })
      expect(t.said().map(message => (message as { text: string }).text).at(-1)).toBe('打开 Safari 了。')
      expect(t.bubbles().at(-1)).toBe('打开 Safari 了。')
    })

    it('does not react while the switch of her menu keeps her quiet', async () => {
      const t = await greeted('voice\n')
      t.win().fromStage({ v: 1, type: 'menu.open', x: 0, y: 0 })
      const menu = t.children[0]!.sent.filter(message => message.type === 'body.menu-open').at(-1) as Extract<BodyInbound, { type: 'body.menu-open' }>
      t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request: menu.request, windowId: 4242, action: { type: 'quiet' } })
      // Her goodbye to the switch runs to its end. The two child processes go on beating meanwhile, or they would
      // be taken for lost.
      const goodbye = t.win().toStage.filter(message => message.type === 'action.play').at(-1)!.name as ActionName
      for (let passed = 0, seq = 1; passed < ACTION_MS[goodbye]; passed += 250, seq += 1) {
        t.clock.advance(Math.min(250, ACTION_MS[goodbye] - passed))
        t.children[0]!.events.onMessage({ v: 1, type: 'body.heartbeat', seq })
        t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
      }
      expect([t.children.length, t.voices.length]).toEqual([1, 1])
      const before = { said: t.said().length, bubbles: t.bubbles().length }
      call(t)
      expect(played(t)).toEqual([])
      expect(t.said()).toHaveLength(before.said)
      expect(t.bubbles()).toHaveLength(before.bubbles)
    })

    it('makes a light curtsy in silence while she is muted or a meeting is seen', async () => {
      for (const gate of [{ muted: true, meeting: false }, { muted: false, meeting: true }]) {
        const t = await greeted('voice\n')
        await t.send({ type: 'voice-gate', listening: false, ...gate })
        call(t)
        expect(played(t)).toEqual(['curtsyLight'])
        expect(t.said()).toEqual([])
      }
    })

    it('does nothing while she is hidden or in a game', async () => {
      for (const command of [{ type: 'hide' }, { type: 'quiet', on: true, reason: 'game' }, { type: 'quiet', on: true, reason: 'dnd' }]) {
        const t = await greeted('voice\n')
        await t.send(command)
        call(t)
        expect(played(t), JSON.stringify(command)).toEqual([])
        expect(t.said()).toEqual([])
      }
    })

    it('has a switch in the menu, which stops the watch when nothing else needs it', async () => {
      const t = await greeted('voice\n')
      const open = () => {
        t.win().fromStage({ v: 1, type: 'menu.open', x: 0, y: 0 })
        return t.children[0]!.sent.filter(message => message.type === 'body.menu-open').at(-1) as Extract<BodyInbound, { type: 'body.menu-open' }>
      }
      const menu = open()
      expect(menu.greet).toBe(true)
      t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request: menu.request, windowId: 4242, action: { type: 'greet' } })
      expect(t.children[0]!.sent.at(-1)).toEqual({ v: 1, type: 'body.app-watch', on: false })
      expect(t.writes.at(-1)).toEqual({ path: 'raycast-greet.json', text: '{"v":1,"on":false}' })
      call(t)
      expect(played(t)).toEqual([])
      expect(open().greet).toBe(false)
    })
  })

  it('stops the voice process with the layer', async () => {
    const t = await voiced('voice\n')
    await t.layer.dispose()
    expect(t.voices[0]!.killed).toBe(true)
  })
})

describe('main layer: physics that has weight (PRO-1246)', () => {
  const air = (seq: number, extra: Record<string, unknown> = {}) => ({ v: 1, type: 'body.frame', seq, x: 300, y: 200, standingOn: { kind: 'air' }, events: [], vx: 1500, vy: -300, ...extra })

  it('tells the body how often each display draws', async () => {
    const t = await startReady({ body: true, displayBounds: [WORK_AREA], displayRates: [144] })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(t.children[0]?.sent.find(message => message.type === 'body.world')).toMatchObject({ displayRates: [144] })
  })

  it('passes the time to the landing and the change of speed of her window to the stage', async () => {
    const t = await startReady({ body: true })
    t.children[0]?.events.onMessage(air(1, { eta: 0.8 }))
    expect(motions(t).at(-1)).toMatchObject({ state: 'air', eta: 0.8 })
    t.children[0]?.events.onMessage({ v: 1, type: 'body.frame', seq: 2, x: 320, y: 200, standingOn: { kind: 'window', windowId: 8 }, events: [], jolt: { vx: 900, vy: 0 } })
    expect(t.win().toStage).toContainEqual({ v: 1, type: 'motion.jolt', vx: 900, vy: 0 })
  })

  it('adds the swing of her body to the speed that she is let go with', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: 300, y: 200 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: 300, y: 200, sway: { vx: 250, vy: 0 } })
    expect(t.children[0]?.sent.at(-1)).toMatchObject({ type: 'body.release', vx: 250, vy: 0 })
  })

  it('goes home by the frames of a body that knows its world, and not at once', async () => {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    const away = { ...HOME, x: 5, y: 5 }
    t.win().setBounds(away)
    await sendCommand(t.socketPath, { v: 1, type: 'home' })
    expect(t.win().bounds).toEqual(away)
    expect(t.children[0]?.sent.at(-2)).toEqual({ v: 1, type: 'body.home', windowX: HOME.x, windowY: HOME.y })
  })
})

describe('the desktop watchers (PRO-1251)', () => {
  const FLAGS = { meeting: false, focus: false, game: false, wechat: false, wechatNight: true, studying: false, appQuiet: false, appMore: false, busy: false, chatOpen: false }

  async function watched(moved: string) {
    const t = await setup({ moved })
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    t.voices[0]?.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const send = async (command: object) => JSON.parse((await talk(t.socketPath, `${JSON.stringify({ v: 1, ...command })}\n`, 1))[0] ?? '{}') as Record<string, unknown>
    const toWatch = <T extends WatchInbound['type']>(type: T) => t.desks.at(-1)!.sent.filter(message => message.type === type)
    const fromWatch = (message: object) => t.desks.at(-1)!.events.onMessage({ v: 1, ...message })
    const bubbles = () => t.win().toStage.filter(message => message.type === 'bubble.show').map(message => message.text)
    const voiceSays = () => t.voices.at(-1)?.sent.filter(message => message.type === 'voice.say') ?? []
    const subscribe = async () => {
      const socket = connect(t.socketPath)
      cleanups.push(async () => void socket.destroy())
      const received = { text: '' }
      socket.on('data', chunk => (received.text += chunk.toString('utf8')))
      socket.write('{"v":1,"type":"subscribe"}\n')
      await vi.waitFor(() => expect(received.text).toContain('"ok":true'))
      return { socket, received }
    }
    return { ...t, send, toWatch, fromWatch, bubbles, voiceSays, subscribe }
  }

  const BATTERY = { type: 'desk.say', kind: 'battery', pose: 'akimbo', text: '电量 20%。去插电。', voiced: false }

  it('starts no watch process without a watcher in `moved`, or without her voice', async () => {
    for (const moved of ['voice\n', 'battery\nsitting\n'])
      expect((await watched(moved)).desks, moved).toHaveLength(0)
  })

  it('takes over only what the watch process runs, and holds her until that was asked', async () => {
    const t = await watched('voice\nbattery\nunlock\n')
    // The return and the meal share one path, so `unlock` alone does not move.
    expect(t.toWatch('desk.start')).toEqual([{ v: 1, type: 'desk.start', items: ['battery'] }])
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice'] })
    t.fromWatch({ type: 'desk.running', items: ['battery'] })
    t.clock.advance(1000)
    expect(t.toWatch('desk.main').at(-1)).toMatchObject({ held: true })
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice', 'battery'] })
    t.clock.advance(1000)
    expect(t.toWatch('desk.main').at(-1)).toMatchObject({ held: false, hidden: false })
  })

  it('shows a line of a watcher, says it when it is voiced, and tells the subscriber the kind', async () => {
    const t = await watched('voice\nbattery\n')
    const { received } = await t.subscribe()
    t.fromWatch(BATTERY)
    expect(t.bubbles()).toContain('电量 20%。去插电。')
    expect(t.voiceSays()).toEqual([])
    t.fromWatch({ type: 'desk.say', kind: 'meal', pose: 'tray', text: '……午饭呢？', voiced: true })
    expect(t.voiceSays()).toMatchObject([{ text: '……午饭呢？' }])
    await vi.waitFor(() => expect(received.text).toContain('{"v":1,"event":"said","kind":"meal","text":"……午饭呢？"}'))
    // Only the lines that go into the record of the chat carry their words.
    expect(received.text).toContain('{"v":1,"event":"said","kind":"battery"}')
    expect(t.logger.text).not.toContain('午饭')
  })

  it('ends a loop of the preview when a line of hers is due, and shows the line (PRO-1633)', async () => {
    // Reminders are taken over only with the card of their buttons.
    const t = await watched('voice\nchoice\nreminders\n')
    const preview = (t.layer as unknown as { preview: ActionPreview }).preview
    const plays = () => t.win().toStage.filter(message => message.type === 'action.play' && message.preview === true)
    preview.play('action.nod', { speed: 1, loop: true })
    expect(plays()).toHaveLength(1)
    t.fromWatch({ type: 'desk.say', kind: 'event', text: '到点了。', voiced: false })
    expect(preview.status().last).toMatchObject({ state: 'stopped', why: '她有话要说' })
    expect(t.bubbles()).toContain('到点了。')
    t.clock.advance(60_000)
    expect(plays()).toHaveLength(1)
  })

  it('drops the line while she is hidden, and tells nobody that it was said', async () => {
    const t = await watched('voice\nbattery\n')
    const { received } = await t.subscribe()
    await t.send({ type: 'hide' })
    t.fromWatch(BATTERY)
    t.clock.advance(1000)
    expect(t.toWatch('desk.main').at(-1)).toMatchObject({ hidden: true })
    t.fromWatch({ type: 'desk.nag', sit: true, meal: false })
    await vi.waitFor(() => expect(received.text).toContain('"event":"nag"'))
    expect(received.text).not.toContain('"event":"said"')
    expect(t.bubbles()).not.toContain('电量 20%。去插电。')
  })

  it('passes on what Hammerspoon saw, and forgets it when Hammerspoon goes', async () => {
    const t = await watched('voice\nbattery\n')
    t.fromWatch({ type: 'desk.running', items: ['battery'] })
    const { socket } = await t.subscribe()
    expect(t.toWatch('desk.sync')).toHaveLength(1)
    expect(await t.send({ type: 'desk', ...FLAGS, meeting: true })).toEqual({ v: 1, ok: true })
    expect(t.toWatch('desk.hs').at(-1)).toEqual({ v: 1, type: 'desk.hs', connected: true, ...FLAGS, meeting: true })
    socket.destroy()
    await vi.waitFor(() => expect(t.toWatch('desk.hs').at(-1)).toMatchObject({ connected: false, meeting: false }))
  })

  it('gives the watch process the lock, the power, and a pat on the head', async () => {
    const t = await watched('voice\nsitting\n')
    t.powerCallbacks[0]!('lock')
    expect(t.toWatch('desk.system')).toEqual([{ v: 1, type: 'desk.system', event: 'lock' }])
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'head' })
    expect(t.toWatch('desk.event')).toEqual([{ v: 1, type: 'desk.event', name: 'head-tap' }])
  })

  it('leaves the line for a pat on the head to the watch process when it took `touch`', async () => {
    const t = await watched('voice\ntouch\n')
    t.fromWatch({ type: 'desk.running', items: ['touch'] })
    const { received } = await t.subscribe()
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'head' })
    expect(t.toWatch('desk.event')).toEqual([{ v: 1, type: 'desk.event', name: 'head-tap' }])
    expect(t.bubbles()).toEqual([])
    t.fromWatch({ type: 'desk.say', kind: 'touch', text: '……别闹。', voiced: true })
    expect(t.bubbles()).toEqual(['……别闹。'])
    expect(t.voiceSays()).toMatchObject([{ text: '……别闹。' }])
    // Hammerspoon is not asked for a line, and this one does not count as one of its lines of the hour.
    t.fromWatch({ type: 'desk.nag', sit: false, meal: false })
    await vi.waitFor(() => expect(received.text).toContain('"event":"nag"'))
    expect(received.text).not.toContain('"event":"touch"')
    expect(received.text).not.toContain('"event":"said"')
  })

  it('passes the menu of the menu bar on and a pick back, and drops the menu when Hammerspoon goes', async () => {
    const t = await watched('voice\nmenu\n')
    t.fromWatch({ type: 'desk.running', items: ['menu'] })
    const { socket, received } = await t.subscribe()
    const menu = { shown: true, items: [{ id: 'hide', name: '藏起来', checked: false }, { sep: true }], tip: '夏目', icon: false }
    expect(await t.send({ type: 'desk-menu', ...menu })).toEqual({ v: 1, ok: true })
    expect(t.toWatch('desk.menu').at(-1)).toEqual({ v: 1, type: 'desk.menu', menu })
    t.fromWatch({ type: 'desk.pick', id: 'hide' })
    await vi.waitFor(() => expect(received.text).toContain('{"v":1,"event":"pick","id":"hide"}'))
    // The names in the menu are not logged.
    expect(t.logger.text).not.toContain('藏起来')
    socket.destroy()
    await vi.waitFor(() => expect(t.toWatch('desk.menu').at(-1)).toEqual({ v: 1, type: 'desk.menu' }))
  })

  it('leaves the watchers with Hammerspoon when the watch process fails for good', async () => {
    const t = await watched('voice\nbattery\n')
    t.fromWatch({ type: 'desk.running', items: ['battery'] })
    for (let i = 0; i < 3; i += 1) {
      t.desks.at(-1)!.events.onExit('1')
      t.clock.advance(500)
    }
    expect(t.desks).toHaveLength(3)
    expect(t.layer.isStarted).toBe(true)
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice'] })
    expect(t.logger.text).toContain('desk-disabled')
  })

  const hidden = (t: Awaited<ReturnType<typeof watched>>) => t.win().toStage.filter(message => message.type === 'visibility.set').at(-1)

  it('hides her for a meeting and for do-not-disturb, and keeps her on the Dock for a game', async () => {
    const t = await watched('voice\nmeeting\nfocus\ngame\n')
    for (const reason of ['meeting', 'dnd']) {
      t.fromWatch({ type: 'desk.quiet', reason, on: true })
      expect(hidden(t), reason).toMatchObject({ visible: false })
      t.fromWatch({ type: 'desk.quiet', reason, on: false })
      expect(hidden(t), reason).toMatchObject({ visible: true })
    }
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: true })
    expect(hidden(t)).toMatchObject({ visible: true })
    expect(await t.send({ type: 'say', text: '好了。' })).toMatchObject({ ok: false, reason: 'quiet' })
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: false })
    expect(await t.send({ type: 'say', text: '好了。' })).toEqual({ v: 1, ok: true })
  })

  it('keeps the reasons of the watchers apart from those of the quiet command', async () => {
    const t = await watched('voice\nfocus\n')
    t.fromWatch({ type: 'desk.quiet', reason: 'dnd', on: true })
    await t.send({ type: 'quiet', on: false, reason: 'dnd' })
    await t.send({ type: 'quiet', on: false })
    expect(hidden(t)).toMatchObject({ visible: false })
    t.fromWatch({ type: 'desk.quiet', reason: 'dnd', on: false })
    expect(hidden(t)).toMatchObject({ visible: true })
    t.clock.advance(1000)
    expect(t.toWatch('desk.main').at(-1)).toMatchObject({ dnd: false, meeting: false, game: false })
  })

  it('shows her out of a meeting on `show`, and tells the watch process', async () => {
    const t = await watched('voice\nmeeting\n')
    t.fromWatch({ type: 'desk.quiet', reason: 'meeting', on: true })
    expect(await t.send({ type: 'show' })).toEqual({ v: 1, ok: true })
    expect(hidden(t)).toMatchObject({ visible: true })
    expect(t.toWatch('desk.event')).toContainEqual({ v: 1, type: 'desk.event', name: 'shown' })
  })

  it('does not leave her hidden when the watch process is gone', async () => {
    const t = await watched('voice\nmeeting\n')
    t.fromWatch({ type: 'desk.quiet', reason: 'meeting', on: true })
    t.desks.at(-1)!.events.onExit('1')
    expect(hidden(t)).toMatchObject({ visible: true })
  })

  it('speaks her lines about a meeting in it, and no other line', async () => {
    const t = await watched('voice\nmeeting\n')
    t.fromWatch({ type: 'desk.state', meeting: true })
    t.fromWatch({ type: 'desk.say', kind: 'meeting', pose: 'bow', text: '……我先躲开。', voiced: true })
    expect(t.voiceSays()).toMatchObject([{ text: '……我先躲开。' }])
    t.fromWatch({ type: 'desk.say', kind: 'event', text: '到点了。', voiced: true })
    expect(t.voiceSays()).toHaveLength(1)
    t.fromWatch({ type: 'desk.quiet', reason: 'meeting', on: true })
    expect(t.voices[0]!.sent.at(-1)?.type).toBe('voice.say')
    t.fromWatch({ type: 'desk.quiet', reason: 'dnd', on: true })
    expect(t.voices[0]!.sent.at(-1)?.type).toBe('voice.stop')
  })

  it('tells the subscriber the states that the watchers own', async () => {
    const t = await watched('voice\nmeeting\nfocus\n')
    const { received } = await t.subscribe()
    t.fromWatch({ type: 'desk.state', meeting: true, focus: false })
    await vi.waitFor(() => expect(received.text).toContain('{"v":1,"event":"state","meeting":true,"focus":false}'))
  })

  it('takes over the watchers of the second part that the watch process runs', async () => {
    const all = ['game', 'apps', 'meeting', 'volume', 'screen', 'focus']
    const t = await watched(`voice\n${all.join('\n')}\n`)
    expect(t.toWatch('desk.start')).toEqual([{ v: 1, type: 'desk.start', items: all }])
    t.fromWatch({ type: 'desk.running', items: all })
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice', ...all] })
  })

  it('stops the watch process with the layer', async () => {
    const t = await watched('voice\nbattery\n')
    await t.layer.dispose()
    expect(t.desks[0]!.killed).toBe(true)
  })

  describe('the question of a click (PRO-1340)', () => {
    async function asked(options: { opened?: boolean, result?: 'filled' | 'draft' | 'missing' } = {}) {
      const t = await watched('voice\nnotice\n')
      const fill = vi.fn(async () => options.result ?? 'filled')
      t.deps.openOfficialChat = vi.fn(async () => options.opened ?? true)
      t.deps.fillOfficialChat = fill
      t.fromWatch({ type: 'desk.question', text: '一个问题' })
      await vi.waitFor(() => expect(t.logger.text).toContain('chat-question'))
      /** What the watch process was told to copy. */
      const copied = () => t.toWatch('desk.copy')
      return { ...t, copied, fill }
    }

    it('opens the chat and fills the box, and leaves the clipboard alone', async () => {
      const t = await asked()
      expect(t.fill).toHaveBeenCalledWith('一个问题')
      expect(t.copied()).toEqual([])
      expect(t.bubbles()).toEqual([])
      expect(t.logger.text).not.toContain('一个问题')
    })

    it('puts the question on the clipboard and says so when the box does not take it', async () => {
      const t = await asked({ result: 'missing' })
      expect(t.copied()).toMatchObject([{ text: '一个问题' }])
      expect(t.bubbles().at(-1)).toBe(QUESTION_COPIED_TEXT)
    })

    it('does not write over words that you have not sent', async () => {
      const t = await asked({ result: 'draft' })
      expect(t.copied()).toMatchObject([{ text: '一个问题' }])
      expect(t.bubbles().at(-1)).toBe(QUESTION_DRAFT_TEXT)
    })

    it('copies the question when the chat does not open', async () => {
      const t = await asked({ opened: false })
      expect(t.fill).not.toHaveBeenCalled()
      expect(t.copied()).toMatchObject([{ text: '一个问题' }])
      expect(t.bubbles().at(-1)).toBe(QUESTION_COPIED_TEXT)
    })
  })
})

describe('main layer: trips of her own', () => {
  const place = { screen: 0, on: 'floor', x: 300, sit: false, puts: 3, takes: 0, back: 0, times: [3, 0, 0], at: 1 }
  const spotsText = JSON.stringify({ v: 1, places: [place] })
  const landing = { x: 240, y: 662, width: 120, height: 238 }

  /** She stands, the stage told her figure, and nothing else of hers runs. */
  async function standing() {
    const t = await startReady({ body: true, spotsText })
    let seq = 100
    /** Moves the time, with the heartbeats that keep the body process. */
    const run = (ms: number) => {
      for (let at = 0; at < ms; at += 500) {
        t.clock.advance(500)
        t.children[0]?.events.onMessage({ v: 1, type: 'body.heartbeat', seq: seq++ })
      }
    }
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    t.children[0]?.events.onMessage(dockFrame(1, HOME.x))
    run(10_000)
    const sent = (type: BodyInbound['type']) => t.children[0]!.sent.filter(message => message.type === type)
    return { ...t, run, sent }
  }

  it('sends the body to your place when asked, and lets clicks through her after she lands', async () => {
    const t = await standing()
    expect(await sendCommand(t.socketPath, { v: 1, type: 'roam' })).toEqual([{ v: 1, ok: true }])
    t.run(3500)
    expect(t.sent('body.go')).toMatchObject([{ id: 1, x: 300, on: 'floor', pose: 'stand', area: { width: WORK_AREA.width } }])
    t.children[0]!.events.onMessage({ v: 1, type: 'body.trip', id: 1, phase: 'crouch', look: { x: 300, y: 780 }, landing })
    expect(t.win().toStage.some(message => message.type === 'gaze.set')).toBe(true)
    // The pointer is on her as she jumps.
    t.win().fromStage({ v: 1, type: 'hit.region', rects: [FIGURE] })
    t.cursor.x = HOME.x + FIGURE.x + FIGURE.width / 2
    t.cursor.y = 380 + FIGURE.y + FIGURE.height / 2
    t.children[0]!.events.onMessage(dockFrame(2, HOME.x))
    t.run(500)
    expect(t.win().ignoring.at(-1)).toBe(false)
    const before = t.win().toStage.length
    t.children[0]!.events.onMessage({ ...airFrame(3), own: true })
    t.children[0]!.events.onMessage({ ...dockFrame(4, HOME.x, ['landed']), own: true, impact: { kind: 'land', vx: 100, vy: 900 } })
    t.children[0]!.events.onMessage({ v: 1, type: 'body.trip', id: 1, phase: 'arrived' })
    expect(t.win().ignoring.at(-1)).toBe(true)
    // Her own jump draws no face of surprise.
    expect(t.win().toStage.slice(before).filter(message => message.type === 'expression.set')).toEqual([])
    const [answer] = await sendCommand(t.socketPath, { v: 1, type: 'places' })
    expect(answer).toMatchObject({ ok: true, stay: false, places: [place], last: { why: 'asked', result: 'arrived' } })
  })

  it('has the two rows in the menu, and keeps what you choose', async () => {
    const t = await standing()
    const open = () => {
      t.win().fromStage({ v: 1, type: 'menu.open', x: -25, y: 60 })
      return t.sent('body.menu-open').at(-1) as Extract<BodyInbound, { type: 'body.menu-open' }>
    }
    const choose = async (type: 'stay' | 'forget') => {
      t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request: open().request, windowId: 4242, action: { type } })
      await flush()
    }
    expect(open().stay).toBe(false)
    t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request: open().request, windowId: 4242 })
    await choose('stay')
    expect(open().stay).toBe(true)
    t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request: open().request, windowId: 4242 })
    expect(await sendCommand(t.socketPath, { v: 1, type: 'roam' })).toMatchObject([{ ok: false }])
    await choose('forget')
    expect(JSON.parse(t.writes.at(-1)!.text)).toMatchObject({ v: 1, places: [] })
  })

  it('takes no walk while a song plays or osu! is in front, and may again after', async () => {
    const t = await standing()
    const act = (name: string) => sendCommand(t.socketPath, { v: 1, type: 'act', name })
    const walk = async () => (await sendCommand(t.socketPath, { v: 1, type: 'walk', by: 200 }))[0]
    for (const [start, stop] of [['music.start', 'music.stop'], ['osu.select', 'osu.stop']] as const) {
      await act(start)
      // Past what she does when it starts, so that nothing but the sound holds her back.
      t.run(6000)
      expect(await walk(), start).toMatchObject({ ok: false })
      await act(stop)
    }
    expect(t.sent('body.go')).toEqual([])
    t.run(6000)
    expect(await walk()).toMatchObject({ ok: true })
    expect(t.sent('body.go')).toMatchObject([{ on: 'here' }])
  })

  it('ends a walk for a scroll on her, and takes the new size', async () => {
    const t = await standing()
    await sendCommand(t.socketPath, { v: 1, type: 'walk', by: 200 })
    t.children[0]!.events.onMessage({ v: 1, type: 'body.trip', id: 1, phase: 'walk' })
    t.children[0]!.events.onMessage({ v: 1, type: 'body.scroll', windowId: 4242, delta: 1, precise: false })
    expect(t.sent('body.go-stop')).toMatchObject([{ id: 1 }])
    expect(t.win().bounds.height).toBe(windowSizeFor(1.04).height)
  })

  it('ends the trip when you send her home', async () => {
    const t = await standing()
    await sendCommand(t.socketPath, { v: 1, type: 'roam' })
    t.run(3500)
    await sendCommand(t.socketPath, { v: 1, type: 'home' })
    expect(t.sent('body.go-stop')).toEqual([{ v: 1, type: 'body.go-stop', id: 1 }])
  })
})

describe('main layer: the facing command (PRO-1071)', () => {
  const turns = (t: Fixture) => t.win().toStage.flatMap(message => (message.type === 'facing.set' ? [message.degrees] : []))

  async function standing() {
    const t = await startReady({ body: true })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    t.children[0]?.events.onMessage(dockFrame(1, HOME.x))
    const face = async (degrees: number) => (await sendCommand(t.socketPath, { v: 1, type: 'facing', degrees }))[0]
    return { ...t, face }
  }

  it('turns her while she stands', async () => {
    const t = await standing()
    expect(await t.face(90)).toEqual({ v: 1, ok: true })
    expect(turns(t).at(-1)).toBe(90)
  })

  it('refuses a number out of range', async () => {
    const t = await standing()
    expect(await t.face(400)).toEqual({ v: 1, ok: false, reason: 'invalid' })
    expect(turns(t)).toEqual([])
  })

  it('does not turn her while she walks, is in the air, or sits', async () => {
    const t = await standing()
    const walk = { dir: 1, phase: 0, speed: 40, loop: true, pace: 'usual' }
    for (const [frame, reason] of [
      [{ ...dockFrame(2, HOME.x), own: true, walk }, 'moving'],
      [airFrame(3), 'air'],
      [sitFrame(4, false), 'sitting'],
    ] as const) {
      t.children[0]?.events.onMessage(frame)
      const before = turns(t).length
      expect(await t.face(90), reason).toEqual({ v: 1, ok: false, reason })
      expect(turns(t).length, reason).toBe(before)
    }
  })

  it('does not turn her while you hold her', async () => {
    const t = await standing()
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'move', x: HOME.x + 40 - 200, y: HOME.y + 100 - 50 })
    const before = turns(t).length
    expect(await t.face(90)).toEqual({ v: 1, ok: false, reason: 'held' })
    expect(turns(t).length).toBe(before)
  })

  it('says that she is hidden', async () => {
    const t = await standing()
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    expect(await t.face(90)).toEqual({ v: 1, ok: false, reason: 'hidden' })
  })
})

describe('main layer: music and osu! (PRO-1264)', () => {
  async function watched(options: SetupOptions = {}) {
    const t = await setup({ moved: 'voice\ngame\nmusic\nosu\n', ...options })
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    t.voices[0]?.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const send = async (command: object) => JSON.parse((await talk(t.socketPath, `${JSON.stringify({ v: 1, ...command })}\n`, 1))[0] ?? '{}') as Record<string, unknown>
    const fromWatch = (message: object) => t.desks.at(-1)!.events.onMessage({ v: 1, ...message })
    const stage = (type: string) => t.win().toStage.filter(message => message.type === type)
    const voiceSays = () => t.voices.at(-1)?.sent.filter(message => message.type === 'voice.say') ?? []
    /** Time goes on while both processes say that they live: without that they are taken for dead. */
    const pass = (ms: number): void => {
      for (let done = 0; done < ms; done += 500) {
        t.voices.at(-1)?.events.onMessage({ v: 1, type: 'voice.heartbeat' })
        fromWatch({ type: 'desk.heartbeat' })
        t.clock.advance(Math.min(500, ms - done))
      }
    }
    fromWatch({ type: 'desk.heartbeat' })
    return { ...t, send, fromWatch, stage, voiceSays, pass }
  }

  it('keeps passing through across focus changes and stage replacement until all games leave', async () => {
    const t = await watched()
    const hit = { v: 1, type: 'hit.region', rects: [{ x: 0, y: 0, width: 300, height: 300 }] }
    t.cursor.x = HOME.x + 50
    t.cursor.y = HOME.y + 50
    t.win().fromStage(hit)
    expect(t.win().ignoring.at(-1)).toBe(false)
    t.fromWatch({ type: 'desk.osu', screen: 'select', move: false })
    expect(t.win().ignoring.at(-1)).toBe(true)
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: true })
    t.fromWatch({ type: 'desk.osu', screen: 'none', move: false })
    t.pass(1100)
    expect(t.win().ignoring.at(-1)).toBe(true)
    t.win().rendererGone()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    t.win().fromStage(hit)
    for (let i = 0; i < 60; i++) {
      t.fromWatch({ type: 'desk.quiet', reason: 'game', on: i % 2 === 1 })
      t.pass(150)
    }
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: false })
    t.pass(999)
    expect(t.win().ignoring).toEqual([true])
    t.pass(1)
    expect(t.win().ignoring).toEqual([true, false])
  })

  it('takes both over once the watch process runs them', async () => {
    const t = await watched()
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice'] })
    t.fromWatch({ type: 'desk.running', items: ['game', 'music', 'osu'] })
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice', 'game', 'music', 'osu'] })
  })

  it('gives a tap on her to the line that waits for a click, and pets her at the next one', async () => {
    const t = await watched()
    const tap = () => t.win().fromStage({ v: 1, type: 'body.tap', part: 'head' })
    const clicks = () => t.desks.at(-1)!.sent.filter(message => (message as { type: string }).type === 'desk.click')
    t.fromWatch({ type: 'desk.say', kind: 'download', text: '下好了 2 个。点我一下在访达里打开。', voiced: false, claim: 4 })
    tap()
    expect(clicks()).toEqual([{ v: 1, type: 'desk.click', claim: 4 }])
    expect(t.stage('bubble.show')).toHaveLength(1)
    tap()
    expect(clicks()).toHaveLength(1)
    expect(t.stage('bubble.show')).toHaveLength(2)
  })

  it('goes on in osu! although the game keeps her quiet, with no voice and no bubble during a play', async () => {
    const t = await watched()
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: true })
    t.fromWatch({ type: 'desk.osu', screen: 'play', move: true })
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'nod' })
    expect(t.stage('stage.mode').at(-1)).toMatchObject({ game: true })
    expect(t.stage('bubble.show')).toEqual([])
    t.fromWatch({ type: 'desk.osu', screen: 'results', move: true, cue: 'pass' })
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'none' })
    expect(t.stage('action.play')).toHaveLength(1)
    expect(t.stage('bubble.show')).toHaveLength(1)
    expect(t.voiceSays()).toEqual([])
  })

  it('stops for a meeting in the middle of a play', async () => {
    const t = await watched()
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: true })
    t.fromWatch({ type: 'desk.osu', screen: 'play', move: true })
    t.fromWatch({ type: 'desk.quiet', reason: 'meeting', on: true })
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'none' })
    t.fromWatch({ type: 'desk.osu', screen: 'results', move: true, cue: 'pass' })
    expect(t.stage('bubble.show')).toEqual([])
  })

  it('stops as soon as you record, also during a play, and goes on after it', async () => {
    const t = await watched()
    t.fromWatch({ type: 'desk.osu', screen: 'play', move: true })
    await t.send({ type: 'voice-gate', muted: false, listening: true, meeting: false })
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'none' })
    await t.send({ type: 'voice-gate', muted: false, listening: false, meeting: false })
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'nod' })
  })

  it('stays as quiet as before in another game', async () => {
    const t = await watched()
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: true })
    t.fromWatch({ type: 'desk.music', event: 'start' })
    t.pass(10_000)
    expect(t.stage('groove.set')).toEqual([])
    expect(t.stage('action.play')).toEqual([])
    expect(t.stage('bubble.show')).toEqual([])
  })

  it('does not move for a moment when the watch process goes during another game', async () => {
    const t = await watched()
    t.fromWatch({ type: 'desk.quiet', reason: 'game', on: true })
    t.fromWatch({ type: 'desk.music', event: 'start' })
    t.pass(5000)
    t.desks.at(-1)!.events.onExit('1')
    expect(t.stage('groove.set')).toEqual([])
  })

  it('moves to a song, and stops when you record or when the watch process is gone', async () => {
    const t = await watched()
    const hear = () => t.fromWatch({ type: 'desk.beat', beat: { in: 200, period: 600, accent: 0.1, size: 1 } })
    t.fromWatch({ type: 'desk.music', event: 'start' })
    hear()
    t.pass(5000)
    expect(t.stage('groove.set').at(-1)!.move).not.toBe('none')
    await t.send({ type: 'voice-gate', muted: false, listening: true, meeting: false })
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'none' })
    await t.send({ type: 'voice-gate', muted: false, listening: false, meeting: false })
    hear()
    t.pass(1000)
    expect(t.stage('groove.set').at(-1)!.move).not.toBe('none')
    t.desks.at(-1)!.events.onExit('1')
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'none' })
  })

  it('moves to a song in full screen, and goes on listening as the full screen comes and goes (PRO-1368)', async () => {
    const t = await watched({ body: true })
    let seq = 0
    const screen = (fullscreen: boolean): void => t.children[0]?.events.onMessage({ ...dockFrame(++seq, HOME.x), y: HOME.y, ...(fullscreen ? { fullscreen } : {}) })
    /** With heartbeats of the body too, or it would be started again and forget the full screen. */
    const run = (ms: number): void => {
      for (let done = 0; done < ms; done += 500) {
        t.children[0]?.events.onMessage({ v: 1, type: 'body.heartbeat', seq: ++seq })
        t.pass(500)
      }
    }
    const asked = () => t.desks.at(-1)!.sent.filter(message => message.type === 'desk.beats').map(message => (message as { on: boolean }).on)
    screen(true)
    t.fromWatch({ type: 'desk.music', event: 'start' })
    t.fromWatch({ type: 'desk.beat', beat: { in: 200, period: 600, accent: 0.1, size: 1 } })
    run(3000)
    expect(asked()).toEqual([true])
    expect(t.stage('groove.set').at(-1)).toMatchObject({ level: 1 })
    expect(t.stage('groove.set').at(-1)!.move).not.toBe('none')
    for (const fullscreen of [false, true]) {
      screen(fullscreen)
      run(500)
    }
    expect(asked()).toEqual([true])
    expect(t.stage('groove.beat').filter(message => !('beat' in message))).toEqual([])
    t.fromWatch({ type: 'desk.quiet', reason: 'meeting', on: true })
    expect(t.stage('groove.set').at(-1)).toMatchObject({ move: 'none' })
    expect(asked()).toEqual([true, false])
  })

  it('requests beats only for the current player after a delayed NetEase answer', async () => {
    const { rig } = await import('../watch/test-support')
    const t = await watched()
    const w = rig({ items: ['music'] })
    const open = (...apps: string[]) => w.sense({ kind: 'music', apps })
    const forward = async () => {
      await new Promise<void>(resolve => setImmediate(resolve))
      for (const { event } of w.of('desk.music').slice(sent))
        t.fromWatch({ type: 'desk.music', event })
      sent = w.of('desk.music').length
      return t.desks.at(-1)!.sent.filter(message => message.type === 'desk.beats')
    }
    let sent = 0
    w.player.now = { playing: false, netease: true }
    open('com.netease.163music')
    w.player.now = { playing: false }
    open('com.apple.Music')
    expect.soft(await forward()).toEqual([])
    w.player.now = { playing: true, music: true, track: 1 }
    w.time.advance(3)
    expect(await forward()).toEqual([{ v: 1, type: 'desk.beats', on: true }])
    expect(w.of('desk.music').map(message => message.event)).toEqual(['start'])
  })

  it('asks for the beat while a song plays, hands it to the stage, and says when the permission is missing', async () => {
    const t = await watched()
    const asked = () => t.desks.at(-1)!.sent.filter(message => message.type === 'desk.beats').map(message => (message as { on: boolean }).on)
    expect(await t.send({ type: 'beats' })).toEqual({ v: 1, ok: true, listening: false, permission: 'unknown', failed: false })
    t.fromWatch({ type: 'desk.music', event: 'start' })
    expect(asked()).toEqual([true])
    const beat = { in: 200, period: 600, accent: 0.1, size: 1.1 }
    t.fromWatch({ type: 'desk.beat-state', listening: true, permission: 'granted', failed: false })
    t.fromWatch({ type: 'desk.beat', beat })
    expect(t.stage('groove.beat').at(-1)).toEqual({ v: 1, type: 'groove.beat', beat })
    expect(await t.send({ type: 'beats' })).toEqual({ v: 1, ok: true, listening: true, permission: 'granted', failed: false, period: 600 })
    await t.send({ type: 'speak', durationMs: 2000 })
    expect(t.desks.at(-1)!.sent.filter(message => message.type === 'desk.beats-hold').at(-1)).toEqual({ v: 1, type: 'desk.beats-hold', ms: 2300 })
    t.fromWatch({ type: 'desk.music', event: 'pause' })
    expect(asked()).toEqual([true, false])
    expect(t.stage('groove.beat').at(-1)).toEqual({ v: 1, type: 'groove.beat' })
    t.fromWatch({ type: 'desk.beat-state', listening: false, permission: 'missing', failed: false })
    expect(await t.send({ type: 'beats' })).toMatchObject({ listening: false, permission: 'missing' })
    expect(t.logger.lines.filter(line => line.includes('desk-beat-state'))).toEqual([
      '[natsume] desk-beat-state listening=true permission=granted failed=false',
      '[natsume] desk-beat-state listening=false permission=missing failed=false',
    ])
  })

  it('shows one of them by its name from the control socket', async () => {
    const t = await watched()
    expect(await t.send({ type: 'act', name: 'osu.pass' })).toEqual({ v: 1, ok: true })
    expect(t.stage('action.play')).toHaveLength(1)
    await t.send({ type: 'act', name: 'music.start' })
    t.pass(5000)
    // osu! is still "in front" of the song until it is stopped.
    expect(t.stage('groove.set')).toEqual([])
    await t.send({ type: 'act', name: 'osu.stop' })
    t.fromWatch({ type: 'desk.beat', beat: { in: 200, period: 600, accent: 0.1, size: 1 } })
    t.pass(1000)
    expect(t.stage('groove.set').at(-1)!.move).not.toBe('none')
  })
})

describe('main layer: the card of choices (PRO-1329)', () => {
  const items = [{ id: 'done', label: '完成' }, { id: 'later', label: '稍后' }]

  async function carded(moved: string) {
    const t = await setup({ moved })
    await t.layer.start()
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    t.voices[0]?.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const send = async (command: object) => JSON.parse((await talk(t.socketPath, `${JSON.stringify({ v: 1, ...command })}\n`, 1))[0] ?? '{}') as Record<string, unknown>
    const fromWatch = (message: object) => t.desks.at(-1)!.events.onMessage({ v: 1, ...message })
    const shown = () => t.win().toStage.flatMap(message => message.type === 'choices.show' ? [message] : [])
    const hides = () => t.win().toStage.filter(message => message.type === 'choices.hide')
    const click = (id: string) => t.win().fromStage({ v: 1, type: 'choice.pick', ticket: shown().at(-1)!.ticket, id })
    const subscribe = async () => {
      const socket = connect(t.socketPath)
      cleanups.push(async () => void socket.destroy())
      const received = { text: '' }
      socket.on('data', chunk => (received.text += chunk.toString('utf8')))
      socket.write('{"v":1,"type":"subscribe"}\n')
      await vi.waitFor(() => expect(received.text).toContain('"ok":true'))
      return received
    }
    return { ...t, send, fromWatch, shown, hides, click, subscribe }
  }

  const offer = { type: 'choices', id: 1, items, ttlMs: 60_000 }

  it('leaves the card with Hammerspoon without `choice` in `moved`', async () => {
    const t = await carded('voice\n')
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice'] })
    expect(await t.send(offer)).toMatchObject({ ok: false })
    expect(t.shown()).toEqual([])
  })

  it('shows the card of the sender, and tells it the pick one time', async () => {
    const t = await carded('voice\nchoice\n')
    expect(await t.send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: ['voice', 'choice'] })
    const received = await t.subscribe()
    expect(await t.send(offer)).toEqual({ v: 1, ok: true })
    expect(t.shown()).toMatchObject([{ items, ttlMs: 60_000 }])
    t.click('done')
    t.click('done')
    await vi.waitFor(() => expect(received.text).toContain('"event":"choice","id":1,"pick":"done"'))
    expect(received.text.match(/"event":"choice"/g)).toHaveLength(1)
    expect(t.logger.text).not.toContain('完成')
  })

  it('refuses a card while she is quiet or hidden, and takes away the one that is up', async () => {
    const t = await carded('voice\nchoice\n')
    const received = await t.subscribe()
    await t.send(offer)
    await t.send({ type: 'quiet', on: true, reason: 'game' })
    t.clock.advance(600)
    expect(t.hides()).toHaveLength(1)
    await vi.waitFor(() => expect(received.text).toContain('"event":"choice","id":1,"gone":true'))
    expect(await t.send({ ...offer, id: 2 })).toMatchObject({ ok: false, reason: 'quiet' })
    await t.send({ type: 'quiet', on: false })
    await t.send({ type: 'hide' })
    expect(await t.send({ ...offer, id: 3 })).toMatchObject({ ok: false, reason: 'hidden' })
  })

  it('says nothing and keeps the card when the official chat opened, and says how to open it when it did not', async () => {
    const t = await carded('voice\nchoice\n')
    const open = vi.fn(async () => true)
    t.deps.openOfficialChat = open
    const bubbles = () => t.win().toStage.filter(message => message.type === 'bubble.show')
    await t.send(offer)
    t.win().fromStage({ v: 1, type: 'chat.open' })
    await vi.waitFor(() => expect(t.logger.text).toContain('chat-open'))
    expect(bubbles()).toEqual([])
    expect(t.hides()).toEqual([])
    open.mockResolvedValue(false)
    t.win().fromStage({ v: 1, type: 'chat.open' })
    await vi.waitFor(() => expect(bubbles()).toHaveLength(1))
    expect(t.hides()).toHaveLength(1)
  })

  it('takes the card away when the screens change', async () => {
    const t = await carded('voice\nchoice\n')
    await t.send(offer)
    for (const callback of t.systemCallbacks)
      callback('screens')
    expect(t.hides()).toHaveLength(1)
    t.click('done')
    expect(t.hides()).toHaveLength(1)
  })

  it('passes a pick on a card of a watcher to the watch process, and a new line takes the card away', async () => {
    const t = await carded('voice\nchoice\nreminders\n')
    const line = { type: 'desk.say', kind: 'todo', pose: 'agenda', text: '到点了：交报告', voiced: false, card: { ticket: 7, items, ttlMs: 60_000 } }
    const picks = () => t.desks.at(-1)!.sent.filter(message => message.type === 'desk.choose')
    t.fromWatch(line)
    t.click('later')
    expect(picks()).toEqual([{ v: 1, type: 'desk.choose', ticket: 7, id: 'later' }])
    t.fromWatch(line)
    await t.send({ type: 'say', text: '另一句' })
    expect(t.hides().at(-1)).toMatchObject({ keepBubble: true })
    t.click('done')
    expect(picks()).toHaveLength(1)
  })
})

describe('main layer: the settings', () => {
  async function withSettings(moved: string, options: SetupOptions = {}, saved?: string, prepare?: (deps: MainLayerDeps, folder: string) => Promise<void>) {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-layer-settings-'))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    const path = join(folder, 'settings.json')
    if (saved !== undefined)
      await writeFile(path, saved)
    const windows = { opened: 0, loads: 0, updates: [] as string[], message: (_message: unknown) => {}, closed: () => {} }
    const t = await setup({
      ...options,
      moved,
      settings: {
        statePath: join(folder, 'state.json'),
        ...(saved !== undefined ? { prefsDir: folder } : {}),
        checkAssets: async () => true,
        createWindow: (handlers) => {
          windows.opened++
          windows.message = handlers.message
          windows.closed = handlers.closed
          return {
            push: () => { windows.loads++ },
            beatStatus: (status: string) => windows.updates.push(status),
            focus: () => {},
            close: () => {},
          }
        },
        run: async () => ({ code: 44, stdout: '' }),
        get: async () => 200,
        cacheDir: join(folder, 'tts'),
        logsDir: join(folder, 'logs'),
        pickApp: async () => undefined,
      },
    })
    await prepare?.(t.deps, folder)
    expect(await t.layer.start()).toEqual({ started: true })
    t.win().fromStage({ v: 1, type: 'stage.ready' })
    return { ...t, path, opened: windows }
  }

  it('gives no larger size than fits from the slider (PRO-1648)', async () => {
    const t = await withSettings('settings\n', {}, '{}')
    await sendCommand(t.socketPath, { v: 1, type: 'open-settings' })
    t.opened.message({ type: 'natsume', key: 'natsume.scale', value: 3 })
    expect(t.win().bounds.height).toBe(windowSizeFor(1.73).height)
    expect(t.win().bounds.y + t.win().bounds.height).toBe(HOME.y + HOME.height)
  })

  describe('the preview of the window (PRO-1633)', () => {
    async function previewing() {
      const t = await withSettings('settings\n', {}, '{}')
      await sendCommand(t.socketPath, { v: 1, type: 'open-settings' })
      const page = (message: Record<string, unknown>) => t.opened.message({ type: 'preview', ...message })
      const plays = () => t.win().toStage.filter(message => message.type === 'action.play')
      const loopNod = () => {
        page({ act: 'loop', v: true })
        page({ act: 'play', name: 'action.nod' })
        t.clock.advance(5000)
        expect(plays().length).toBeGreaterThan(1)
      }
      /** No further round comes in a minute. */
      const stopped = () => {
        const count = plays().length
        t.clock.advance(60_000)
        expect(plays()).toHaveLength(count)
      }
      return { ...t, page, plays, loopNod, stopped }
    }

    it('plays what was picked, and nothing for another name', async () => {
      const t = await previewing()
      t.page({ act: 'play', name: 'action.nod' })
      expect(t.plays()).toEqual([{ v: 1, type: 'action.play', name: 'nod', rate: 1, preview: true }])
      t.page({ act: 'play', name: 'tapHead' })
      t.page({ act: 'play', name: 'action.fly' })
      expect(t.plays()).toHaveLength(1)
    })

    it('sends what the stage takes at the slowest speed', async () => {
      const t = await previewing()
      const sent = (type: string) => t.win().toStage.filter(message => message.type === type)
      t.page({ act: 'speed', v: 0.25 })
      t.page({ act: 'play', name: 'face.smile' })
      expect(sent('expression.set').at(-1)).toMatchObject({ name: 'smile', holdMs: 16_000 })
      t.page({ act: 'play', name: 'groove.sway' })
      expect(sent('groove.set').at(-1)).toMatchObject({ move: 'sway', level: 1 })
      expect(sent('groove.beat').at(-1)).toMatchObject({ beat: { in: 0, period: 2000 } })
      t.page({ act: 'stop' })
      expect(sent('groove.set').at(-1)).toMatchObject({ move: 'none', level: 0 })
      expect(sent('groove.beat').at(-1)).not.toHaveProperty('beat')
    })

    it('stops a loop when the window goes with no word', async () => {
      const t = await previewing()
      t.loopNod()
      t.opened.closed()
      t.stopped()
    })

    it('stops a loop when she is hidden', async () => {
      const t = await previewing()
      t.loopNod()
      await sendCommand(t.socketPath, { v: 1, type: 'hide' })
      t.stopped()
      t.page({ act: 'play', name: 'action.nod' })
      t.stopped()
    })

    it('stops a loop when you pick her up', async () => {
      const t = await previewing()
      t.loopNod()
      t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
      t.stopped()
    })

    it('does not bring a loop to a new stage', async () => {
      const t = await previewing()
      t.loopNod()
      t.win().rendererGone()
      t.win().fromStage({ v: 1, type: 'stage.ready' })
      t.stopped()
    })

    it('plays in quiet with no sound and no bubble, and she stays quiet', async () => {
      const t = await previewing()
      await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true })
      t.clock.advance(5000)
      const before = t.win().toStage.length
      t.page({ act: 'play', name: 'face.smile' })
      t.clock.advance(10_000)
      const since = t.win().toStage.slice(before)
      expect(since.filter(message => message.type === 'expression.set')).toMatchObject([{ name: 'smile', holdMs: 4000 }])
      expect(since.filter(message => message.type === 'bubble.show' || message.type === 'speech.start')).toEqual([])
      expect(await sendCommand(t.socketPath, { v: 1, type: 'say', text: 'hi' })).toEqual([{ v: 1, ok: false, reason: 'quiet' }])
    })
  })

  /** The settings, her voice, and the watchers of the menu, all of them up. */
  async function withMenu(moved = 'voice\nsettings\nmenu\nmenu-own\nsitting\nstudy\n') {
    const opened: string[][] = []
    const t = await withSettings(moved, { opened })
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const send = async (command: object) => (await sendCommand(t.socketPath, { v: 1, ...command }))[0] as Record<string, unknown>
    const fromWatch = (message: object) => t.desks.at(-1)!.events.onMessage({ v: 1, ...message })
    const toWatch = <T extends WatchInbound['type']>(type: T) => t.desks.at(-1)!.sent.filter((message): message is Extract<WatchInbound, { type: T }> => message.type === type)
    /** The menu that the watch process has now. */
    const menu = () => toWatch('desk.menu').at(-1)?.menu
    const ids = () => menu()?.items.flatMap(item => 'id' in item ? [item.id] : []) ?? []
    fromWatch({ type: 'desk.running', items: ['menu', 'sitting', 'study'] })
    return { ...t, send, fromWatch, toWatch, menu, ids, links: opened }
  }

  const rules = (socket: FakeSocket) => socket.uplink.filter(event => event.type === 'context:update').map(event => event.data.text)

  it.each([
    ['no value is stored', 'voice\nsettings\n', '{}', [REPLY_LANGUAGE_RULE]],
    ['the switch is stored on', 'voice\nsettings\n', '{"reply.chinese":true}', [REPLY_LANGUAGE_RULE]],
    ['the switch is stored off', 'voice\nsettings\n', '{"reply.chinese":false}', []],
    ['the settings are not of the extension', 'voice\n', '{"reply.chinese":false}', [REPLY_LANGUAGE_RULE]],
    ['the file cannot be read', 'voice\nsettings\n', '{', []],
  ])('asks for Chinese replies as the switch says: %s (PRO-1596)', async (_name, moved, saved, expected) => {
    const t = await withSettings(moved, { channel: true }, saved)
    expect(rules(await readyChannel(t))).toEqual(expected)
  })

  it('asks for Chinese replies while the folder of the preferences is not there (PRO-1596)', async () => {
    const t = await withSettings('voice\nsettings\n', { channel: true }, undefined, async (deps, folder) => {
      deps.settings!.prefsDir = join(folder, 'missing')
    })
    expect(rules(await readyChannel(t))).toEqual([REPLY_LANGUAGE_RULE])
  })

  it('takes the rule back when the switch is turned off, and asks again when it is turned on (PRO-1596)', async () => {
    const t = await withSettings('voice\nsettings\n', { channel: true }, '{}')
    const first = await readyChannel(t)
    await sendCommand(t.socketPath, { v: 1, type: 'setting-set', values: { 'reply.chinese': false } })
    await vi.waitFor(() => expect(t.sockets).toHaveLength(2))
    expect(first.closed).toBe(true)
    const second = await readyChannel(t)
    expect(rules(second)).toEqual([])
    await sendCommand(t.socketPath, { v: 1, type: 'setting-set', values: { 'reply.chinese': true } })
    await vi.waitFor(() => expect(rules(second)).toEqual([REPLY_LANGUAGE_RULE]))
    expect(t.sockets).toHaveLength(2)
  })

  it('does not read an answer with the switch off (PRO-1585)', async () => {
    const given = reading()
    const t = await withSettings('voice\nsettings\n', { channel: true, chatReading: given.ports }, '{"voice.readChat":false}')
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    answer(await readyChannel(t), '今天是晴天。')
    await flush()
    expect(given.requests).toEqual([])
  })

  it('does not read an answer, and asks for no Japanese, while no value is stored (PRO-1590)', async () => {
    const given = reading()
    const t = await withSettings('voice\nsettings\n', { channel: true, chatReading: given.ports }, '{}')
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    answer(await readyChannel(t), '今天是晴天。')
    await flush()
    expect(given.requests).toEqual([])
  })

  it('does not read an answer while the folder of the preferences is not there (PRO-1590)', async () => {
    const given = reading()
    const t = await withSettings('voice\nsettings\n', { channel: true, chatReading: given.ports }, undefined, async (deps, folder) => {
      deps.settings!.prefsDir = join(folder, 'missing')
    })
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    answer(await readyChannel(t), '今天是晴天。')
    await flush()
    expect(given.requests).toEqual([])
  })

  it('reads with the stored switch on, and stops when it is turned off (PRO-1585)', async () => {
    const given = reading()
    const t = await withSettings('voice\nsettings\n', { channel: true, chatReading: given.ports }, '{"voice.readChat":true}')
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const socket = await readyChannel(t)
    answer(socket, '今天是晴天。')
    await flush()
    expect(given.requests).toHaveLength(1)
    await sendCommand(t.socketPath, { v: 1, type: 'setting-set', values: { 'voice.readChat': false } })
    // Off is the default, and a default value leaves the file.
    await vi.waitFor(async () => expect(JSON.parse(await readFile(t.path, 'utf8'))).not.toHaveProperty(['voice.readChat']))
    await new Promise(resolve => setTimeout(resolve, 50))
    answer(socket, '明天有雨。')
    await flush()
    expect(given.requests).toHaveLength(1)
  })

  it.each(['missing page', 'page error', 'directory error', 'broken file'])('keeps beats gated after a settings failure: %s', async (failure) => {
    const t = await withSettings('voice\nsettings\nmusic\nosu\n', {}, '{"motion.followBeat":false}', async (deps, folder) => {
      const settings = deps.settings!
      if (failure === 'missing page')
        settings.checkAssets = async () => false
      if (failure === 'page error')
        settings.checkAssets = async () => { throw new Error('unavailable') }
      if (failure === 'directory error')
        settings.prefsDir = join(folder, 'settings.json', 'prefs')
      if (failure === 'broken file')
        await writeFile(join(folder, 'settings.json'), '{')
    })
    const child = t.desks[0]!
    child.events.onMessage({ v: 1, type: 'desk.music', event: 'start' })
    child.events.onMessage({ v: 1, type: 'desk.osu', screen: 'play', move: true })
    expect(child.sent.find(m => m.type === 'desk.start')).toMatchObject({ beatsAllowed: false })
    expect.soft(child.sent.filter(m => m.type === 'desk.beats-allowed' || m.type === 'desk.beats' || m.type === 'desk.beats-check')).toEqual([])
    expect(t.win().toStage.filter(m => m.type === 'groove.set' && m.move === 'nod')).toEqual([])
  })

  it('waits for a delayed settings path instead of treating it as an empty file', async () => {
    const t = await withSettings('voice\nsettings\nmusic\n', {}, '{"motion.followBeat":false}', async (deps) => {
      delete deps.settings!.prefsDir
    })
    const child = t.desks[0]!
    child.events.onMessage({ v: 1, type: 'desk.music', event: 'start' })
    const requests = () => child.sent.filter(m => m.type === 'desk.beats-allowed' || m.type === 'desk.beats')
    expect(requests()).toEqual([])
    await sendCommand(t.socketPath, { v: 1, type: 'settings-file', path: t.path })
    await sendCommand(t.socketPath, { v: 1, type: 'setting-set', values: { 'desktop.tea': false } })
    await vi.waitFor(async () => expect(await readFile(t.path, 'utf8')).toContain('"desktop.tea": false'))
    expect(requests()).toEqual([])
    await sendCommand(t.socketPath, { v: 1, type: 'setting-set', values: { 'motion.followBeat': true } })
    await vi.waitFor(() => expect(requests().map(m => m.type)).toEqual(['desk.beats-allowed', 'desk.beats']))
  })

  it.each(['legacy', 'missing directory', 'empty directory'])('keeps the default beat demand for %s', async (mode) => {
    const t = await withSettings(mode === 'legacy' ? 'voice\nmusic\n' : 'voice\nmusic\nsettings\n', {}, undefined, async (deps, folder) => {
      deps.settings!.prefsDir = mode === 'missing directory' ? join(folder, 'missing') : folder
    })
    const child = t.desks[0]!
    child.events.onMessage({ v: 1, type: 'desk.music', event: 'start' })
    expect(child.sent.filter(m => m.type === 'desk.beats')).toEqual([{ v: 1, type: 'desk.beats', on: true }])
  })

  it.each(['quiet', 'normal'])('wires saved %s activity to both daily scenes and autonomous trips on startup', async (activity) => {
    const place = { screen: 0, on: 'floor', x: 300, sit: false, puts: 3, takes: 0, back: 0, times: [3, 0, 0], at: 1 }
    const t = await withSettings('settings\n', {
      idle: true, body: true, spotsText: JSON.stringify({ v: 1, places: [place] }),
    }, JSON.stringify({ 'motion.activity': activity }))
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    t.children[0]!.events.onMessage(dockFrame(1, HOME.x))
    const faces = () => t.win().toStage.filter(m => m.type === 'expression.set' && 'idle' in m)
    let seq = 1
    const run = (minutes: number) => {
      for (let i = 0; i < minutes * 120; i++) {
        t.clock.advance(500)
        t.children[0]!.events.onMessage({ v: 1, type: 'body.heartbeat', seq: ++seq })
      }
    }
    run(3)
    expect(faces().length > 0).toBe(activity === 'normal')
    run(4)
    expect(faces().length).toBeGreaterThan(0)
    run(15)
    expect(t.children[0]!.sent.some(m => m.type === 'body.go')).toBe(activity === 'normal')
  })

  it('starts the desk gated with a saved opt-out and rejects a window recheck', async () => {
    const t = await withSettings('voice\nsettings\nmusic\n', {}, '{"motion.followBeat":false}')
    const sent = t.desks[0]!.sent
    expect(sent.find(m => m.type === 'desk.start')).toMatchObject({ beatsAllowed: false })
    await sendCommand(t.socketPath, { v: 1, type: 'open-settings' })
    t.opened.message({ type: 'checkBeats' })
    t.desks[0]!.events.onMessage({ v: 1, type: 'desk.music', event: 'start' })
    expect(sent.some(m => m.type === 'desk.beats-check' || m.type === 'desk.beats' || (m.type === 'desk.beats-allowed' && m.allowed))).toBe(false)
    t.desks[0]!.events.onExit('1')
    t.clock.advance(500)
    expect(t.desks).toHaveLength(2)
    const child = t.desks[1]!
    expect(child.sent.find(m => m.type === 'desk.start')).toMatchObject({ beatsAllowed: false })
    child.events.onMessage({ v: 1, type: 'desk.music', event: 'start' })
    const set = (value: boolean) => t.opened.message({ type: 'set', key: 'motion.followBeat', value })
    set(true)
    await vi.waitFor(() => expect(child.sent.filter(m => m.type === 'desk.beats')).toHaveLength(1))
    set(false)
    set(true)
    await vi.waitFor(() => expect(child.sent.filter(m => m.type === 'desk.beats')).toHaveLength(2))
    const beat = { in: 200, period: 600, accent: 0.1, size: 1 }
    const receive = (epoch: number) => child.events.onMessage({ v: 1, type: 'desk.beat', epoch, beat })
    const kept = () => t.win().toStage.filter(m => m.type === 'groove.beat' && m.beat)
    receive(0)
    expect(kept()).toHaveLength(0)
    receive(1)
    expect(kept()).toHaveLength(1)
  })

  it('waits for valid settings and resumes existing demand once on recovery', async () => {
    const t = await withSettings('voice\nsettings\nmusic\n', {}, '{')
    const child = t.desks[0]!
    child.events.onMessage({ v: 1, type: 'desk.music', event: 'start' })
    expect(child.sent.some(m => m.type === 'desk.beats-allowed' || m.type === 'desk.beats')).toBe(false)
    await writeFile(t.path, '{}')
    const refresh = () => sendCommand(t.socketPath, { v: 1, type: 'setting-set', values: { 'desktop.tea': false } })
    await refresh()
    await refresh()
    await vi.waitFor(() => expect(child.sent.filter(m => m.type === 'desk.beats')).toHaveLength(1))
    expect(child.sent.filter(m => m.type === 'desk.beats-allowed')).toHaveLength(1)
  })

  it('withdraws live beat demand when the panel finds an opt-out after a watch error', async () => {
    const t = await withSettings('voice\nsettings\nmusic\n', {}, '{}')
    const child = t.desks[0]!
    child.events.onMessage({ v: 1, type: 'desk.music', event: 'start' })
    expect(child.sent.filter(m => m.type === 'desk.beats')).toHaveLength(1)
    const settings = t.layer['settings']!
    settings['watch']!['current']!.handle.emit('error', new Error())
    await writeFile(t.path, '{"motion.followBeat":false}')
    await sendCommand(t.socketPath, { v: 1, type: 'open-settings' })
    await settings.onPage({ type: 'ready' })
    await settings.idle()
    expect(t.opened.loads).toBeGreaterThan(0)
    expect(child.sent.filter(m => m.type === 'desk.beats-allowed').at(-1)).toMatchObject({ allowed: false })
    t.opened.message({ type: 'checkBeats' })
    expect(child.sent.filter(m => m.type === 'desk.beats-check')).toHaveLength(0)
  })

  it('sends only beat text to open settings and forwards an explicit check to the watcher', async () => {
    const t = await withMenu('voice\nsettings\nmusic\n')
    t.fromWatch({ type: 'desk.heartbeat' })
    t.fromWatch({ type: 'desk.running', items: ['music'] })
    await t.send({ type: 'settings-file', path: t.path })
    // The handoff acknowledges the path before the asynchronous read.
    await vi.waitFor(() => expect(t.toWatch('desk.beats-allowed')).toMatchObject([{ allowed: true }]))
    await t.send({ type: 'open-settings' })
    const initialLoads = t.opened.loads
    expect(t.toWatch('desk.beats-check')).toEqual([])
    t.fromWatch({ type: 'desk.music', event: 'start' })
    expect(t.opened.updates).toEqual(['状态未知'])
    t.fromWatch({ type: 'desk.beat-state', listening: true, permission: 'granted', failed: false })
    expect(t.opened.updates.at(-1)).toContain('正在找拍')
    t.fromWatch({ type: 'desk.beat', beat: { in: 200, period: 600, accent: 0.1, size: 1 } })
    expect(t.opened.updates.at(-1)).toBe('已跟拍')
    t.opened.message({ type: 'checkBeats' })
    expect(t.toWatch('desk.beats-check')).toEqual([{ v: 1, type: 'desk.beats-check' }])
    expect(t.opened.loads).toBe(initialLoads)
  })

  it('owns the menu only with the item, and only once it read the settings', async () => {
    const t = await withMenu()
    expect((await t.send({ type: 'moved' })).moved).not.toContain('menu-own')
    await t.send({ type: 'settings-file', path: t.path })
    await vi.waitFor(async () => expect((await t.send({ type: 'moved' })).moved).toContain('menu-own'))
    // Without Hammerspoon sending anything.
    t.clock.advance(1000)
    await vi.waitFor(() => expect(t.menu()).toMatchObject({ own: true, shown: true, tip: '夏目', icon: true }))
    expect(t.ids()).toEqual(expect.arrayContaining(['bigger', 'tea', 'study:25', 'settings', 'mode:quiet']))
    expect(t.ids()).not.toContain('quit')

    const without = await withMenu('voice\nsettings\nmenu\nsitting\nstudy\n')
    await without.send({ type: 'settings-file', path: without.path })
    await vi.waitFor(async () => expect((await without.send({ type: 'moved' })).moved).toContain('settings'))
    without.clock.advance(1000)
    expect((await without.send({ type: 'moved' })).moved).not.toContain('menu-own')
    expect(without.menu()).toBeUndefined()
  })

  it('carries out a pick itself, and tells Hammerspoon of the one that is only its', async () => {
    const t = await withMenu()
    await t.send({ type: 'settings-file', path: t.path })
    await vi.waitFor(async () => expect((await t.send({ type: 'moved' })).moved).toContain('menu-own'))
    const socket = connect(t.socketPath)
    cleanups.push(async () => void socket.destroy())
    let received = ''
    socket.on('data', chunk => (received += chunk.toString('utf8')))
    socket.write('{"v":1,"type":"subscribe"}\n')
    await vi.waitFor(() => expect(received).not.toBe(''))
    expect(await t.send({ type: 'desk-menu', shown: true, items: [{ id: 'quit', name: '退出', checked: false }], tip: '夏目', icon: true })).toMatchObject({ ok: true })
    await vi.waitFor(() => expect(t.ids()).toContain('quit'))

    t.fromWatch({ type: 'desk.pick', id: 'tea' })
    t.fromWatch({ type: 'desk.pick', id: 'study:25' })
    t.fromWatch({ type: 'desk.pick', id: 'studyStop' })
    expect(t.toWatch('desk.event')).toEqual(expect.arrayContaining([
      { v: 1, type: 'desk.event', name: 'tea-menu' },
      { v: 1, type: 'desk.event', name: 'study-begin', minutes: 25 },
      { v: 1, type: 'desk.event', name: 'study-stop' },
    ]))
    t.fromWatch({ type: 'desk.pick', id: 'settings' })
    await vi.waitFor(() => expect(t.opened.opened).toBe(1))
    t.fromWatch({ type: 'desk.pick', id: 'mode:quiet' })
    await vi.waitFor(async () => expect(await readFile(t.path, 'utf8')).toContain('"desktop.mode": "quiet"'))
    t.fromWatch({ type: 'desk.pick', id: 'quit' })
    await vi.waitFor(() => expect(received).toContain('{"v":1,"event":"pick","id":"quit"}'))
    expect(received).not.toContain('"id":"tea"')
    // Her names and the targets are not logged.
    expect(t.logger.text).not.toContain('喝茶')
  })

  it('takes a focus command from the voice as from the menu', async () => {
    const t = await withMenu()
    await t.send({ type: 'settings-file', path: t.path })
    await vi.waitFor(async () => expect((await t.send({ type: 'moved' })).moved).toContain('menu-own'))
    expect(t.layer.runNatsumeCommand('study:40')).toBe(true)
    expect(t.toWatch('desk.event').at(-1)).toEqual({ v: 1, type: 'desk.event', name: 'study-begin', minutes: 40 })
    expect(t.layer.runNatsumeCommand('quit')).toBe(false)
    expect(t.layer.runNatsumeCommand('open:https://example.com')).toBe(true)
    expect(t.links).toEqual([['https://example.com']])
  })

  it('takes the settings only with the item, and only after it knows where the file is', async () => {
    const t = await withSettings('settings\n')
    expect((await sendCommand(t.socketPath, { v: 1, type: 'moved' }))[0]).toEqual({ v: 1, ok: true, moved: [] })
    expect((await sendCommand(t.socketPath, { v: 1, type: 'open-settings' }))[0]).toMatchObject({ ok: false })
    expect((await sendCommand(t.socketPath, { v: 1, type: 'settings-file', path: t.path }))[0]).toEqual({ v: 1, ok: true })
    // Without her voice: the settings do not need it.
    expect((await sendCommand(t.socketPath, { v: 1, type: 'moved' }))[0]).toEqual({ v: 1, ok: true, moved: ['settings'] })
    expect((await sendCommand(t.socketPath, { v: 1, type: 'setting-set', values: { 'desktop.tea': false } }))[0]).toEqual({ v: 1, ok: true })
    await vi.waitFor(async () => expect(await readFile(t.path, 'utf8')).toContain('"desktop.tea": false'))
    expect((await sendCommand(t.socketPath, { v: 1, type: 'open-settings' }))[0]).toEqual({ v: 1, ok: true })
    expect(t.opened.opened).toBe(1)
  })

  it('takes over the "out loud" of Hammerspoon the first time, and keeps its own after that', async () => {
    for (const [voiceText, taken] of [['{}', true], ['{"muted":false}', false]] as const) {
      const t = await withSettings('voice\nsettings\n', { voiceText })
      const send = (command: object) => sendCommand(t.socketPath, { v: 1, ...command })
      await send({ type: 'settings-file', path: t.path })
      // Hammerspoon has her muted.
      await send({ type: 'voice-gate', muted: true, listening: false, meeting: false })
      const stored = t.writes.filter(write => write.path === 'voice.json').map(write => (JSON.parse(write.text) as { muted?: boolean }).muted)
      expect(stored.at(-1) === true, voiceText).toBe(taken)
      expect(stored.includes(true), voiceText).toBe(taken)
    }
  })

  it('refuses all of it without the item, so Hammerspoon writes and opens its own panel', async () => {
    const t = await withSettings('voice\n')
    for (const command of [{ type: 'settings-file', path: t.path }, { type: 'setting-set', values: {} }, { type: 'open-settings' }])
      expect((await sendCommand(t.socketPath, { v: 1, ...command }))[0]).toMatchObject({ ok: false })
  })
})

describe('main layer: listening without Hammerspoon (PRO-1331)', () => {
  async function listening(watchers: string, prefs?: { names: string[], saved?: string, sync?: boolean }) {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-layer-listen-'))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    const prefsDir = join(folder, 'prefs')
    if (prefs) {
      await mkdir(prefsDir)
      for (const name of prefs.names)
        await writeFile(join(prefsDir, name), '{}')
    }
    const t = await startReady({
      listen: true,
      listenFiles: prefs?.saved,
      // What gives the layer the entry of her menu.
      opened: [],
      moved: `voice\nsettings\nlisten\n${watchers}`,
      settings: {
        statePath: join(folder, 'state.json'),
        sync: prefs?.sync ? { clock: new FakeClock(), git: () => vi.fn() } : undefined,
        prefsDir,
        checkAssets: async () => true,
        createWindow: () => ({ push: () => {}, beatStatus: () => {}, focus: () => {}, close: () => {} }),
        run: async () => ({ code: 44, stdout: '' }),
        get: async () => 200,
        cacheDir: join(folder, 'tts'),
        logsDir: join(folder, 'logs'),
        pickApp: async () => undefined,
      },
    })
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const hear = (message: object) => t.listens[0]!.events.onMessage({ v: 1, ...message })
    const config = () => t.listens[0]!.sent.filter(message => message.type === 'listen.configure').at(-1)
    return { ...t, hear, prefsDir, config, settingsPath: join(folder, 'settings.json') }
  }

  it('says once that she no longer hears when the listen process fails for good (PRO-1469)', async () => {
    const t = await listening('battery\n')
    const notices: unknown[] = []
    t.deps.notify = notice => void notices.push(notice)
    for (let i = 0; i < 3; i += 1) {
      expect(notices).toEqual([])
      t.listens.at(-1)!.events.onExit('1')
      t.clock.advance(500)
    }
    t.clock.advance(500)
    expect(notices).toEqual([PART_STOPPED_NOTICES.listen])
    expect(t.layer.isStarted).toBe(true)
  })

  it('checks readiness twice without acknowledging a handoff for the subscriber (PRO-1403)', async () => {
    const t = await listening('battery\n')
    const socket = connect(t.socketPath)
    cleanups.push(async () => void socket.destroy())
    let received = ''
    socket.on('data', chunk => (received += chunk.toString('utf8')))
    socket.write('{"v":1,"type":"subscribe"}\n')
    await vi.waitFor(() => expect(received).toContain('"ok":true'))

    const send = async (command: object) => JSON.parse((await talk(t.socketPath, `${JSON.stringify({ v: 1, ...command })}\n`, 1))[0]!)
    expect(await send({ type: 'settings-file', path: t.settingsPath })).toMatchObject({ ok: true })
    t.desks[0]!.events.onMessage({ v: 1, type: 'desk.running', items: ['battery'] })
    t.hear({ type: 'listen.state', ready: true, page: {} })
    const told = () => t.desks[0]!.sent.filter(message => message.type === 'desk.told')
    // Startup already sent the initial inactive state.
    const before = t.listens[0]!.sent.length
    const active = () => t.listens[0]!.sent.slice(before).filter(message => message.type === 'listen.active')
    const items = ['voice', 'battery', 'settings', 'listen']
    // The release commands ask this way. It must not count as the subscriber having heard.
    for (let i = 0; i < 2; i++)
      expect(await send({ type: 'moved-status' })).toEqual({ v: 1, ok: true, moved: items })
    expect(told()).toEqual([])
    expect(active()).toEqual([])

    for (let i = 0; i < 2; i++)
      expect(await send({ type: 'moved' })).toEqual({ v: 1, ok: true, moved: items })
    expect(told()).toEqual([{ v: 1, type: 'desk.told', items: ['battery'] }])
    expect(active()).toEqual([{ v: 1, type: 'listen.active', on: true }])
  })

  it('sends new vocabulary paths to listen after a vocabulary-only sync without a handoff', async () => {
    const t = await listening('', { names: ['settings.json'], sync: true })
    expect(t.config()?.files).toBeUndefined()
    const sync = vi.spyOn(PrefsCheckout.prototype, 'sync')
    try {
      const vocabulary = join(t.prefsDir, 'voice-vocabulary.json')
      const own = join(t.prefsDir, 'private-vocab.json')
      for (const path of [vocabulary, own]) {
        sync.mockImplementationOnce(async () => {
          await writeFile(path, '{}')
          return { state: 'ok', changed: [path === vocabulary ? 'voice-vocabulary.json' : 'private-vocab.json'] }
        })
        await t.layer['settings']!.onPage({ type: 'syncNow' })
        await vi.waitFor(() => expect(t.config()?.files).toEqual(path === vocabulary ? { vocabulary } : { vocabulary, private: own }))
      }
      expect(t.writes.some(write => write.path === 'listen-files.json')).toBe(false)
    }
    finally {
      sync.mockRestore()
    }
  })

  it('finds both word lists beside the settings on a new Mac without a handoff (PRO-1410)', async () => {
    const t = await listening('', { names: ['settings.json', 'voice-vocabulary.json', LEGACY_NAMES['voice-vocabulary.json']!, 'private-vocab.json'] })
    expect(t.config()?.files).toEqual({ vocabulary: join(t.prefsDir, 'voice-vocabulary.json'), private: join(t.prefsDir, 'private-vocab.json') })
    expect(listenInboundChannel.parse(t.config()).ok).toBe(true)
    expect(t.writes.some(write => write.path === 'listen-files.json')).toBe(false)
    expect(t.logger.text).not.toContain(t.prefsDir)
  })

  it('uses the old names without creating a private list, and remembers a later explicit handoff (PRO-1410)', async () => {
    const old = LEGACY_NAMES['voice-vocabulary.json']!
    const t = await listening('', { names: [LEGACY_NAMES['settings.json']!, old] })
    const vocabulary = join(t.prefsDir, old)
    expect(t.config()?.files).toEqual({ vocabulary })
    expect(t.logger.text).toContain('private-vocab.json')
    await expect(stat(join(t.prefsDir, 'private-vocab.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    await sendCommand(t.socketPath, { v: 1, type: 'listen-files', vocabulary })
    expect(t.writes.filter(write => write.path === 'listen-files.json')).toEqual([{ path: 'listen-files.json', text: JSON.stringify({ vocabulary }) }])
  })

  it('keeps the saved list even when both local files exist (PRO-1410)', async () => {
    const files = { vocabulary: '/home/user/explicit.json' }
    const t = await listening('', { names: ['settings.json', 'voice-vocabulary.json', 'private-vocab.json'], saved: JSON.stringify(files) })
    expect(t.config()?.files).toEqual(files)
  })

  it('drops the inferred lists when the new settings folder only links to another one (PRO-1410)', async () => {
    const t = await listening('', { names: ['settings.json', 'voice-vocabulary.json', 'private-vocab.json'] })
    const other = join(t.prefsDir, 'other')
    await mkdir(other)
    for (const name of ['voice-vocabulary.json', 'private-vocab.json'])
      await symlink(join(t.prefsDir, name), join(other, name))
    expect(t.config()?.files).toBeDefined()
    await sendCommand(t.socketPath, { v: 1, type: 'settings-file', path: join(other, 'settings.json') })
    await vi.waitFor(() => expect(t.config()?.files).toBeUndefined())
    expect(t.logger.text).toContain('voice-vocabulary.json')
    expect(t.logger.text).toContain('private-vocab.json')
    expect(t.logger.text).not.toContain(t.prefsDir)
  })

  /** The watch process, which gets what the main layer says about the sender and about itself. */
  async function watched() {
    const t = await listening('meeting\nbattery\n')
    const watch = rig({ items: ['meeting', 'battery'] })
    let next = 0
    const forward = () => {
      for (const message of t.desks[0]!.sent.slice(next)) {
        next += 1
        if (message.type !== 'desk.hs')
          continue
        const read = watchInboundChannel.parse(message)
        expect(read.ok).toBe(true)
        if (read.ok)
          watch.handle(read.value)
      }
    }
    /** The listen process says whether you are recorded. */
    const record = (on: boolean) => {
      t.hear({ type: 'listen.busy', busy: on, mic: on, phase: on ? 'listening' : 'idle' })
      forward()
    }
    return { watch, record }
  }

  it('has the watch process look at the calendar after a command of yours added to it (PRO-1340)', async () => {
    const t = await listening('battery\n')
    t.hear({ type: 'listen.calendar' })
    const told = t.desks[0]!.sent.filter(message => message.type === 'desk.calendar')
    expect(told).toEqual([{ v: 1, type: 'desk.calendar' }])
    expect(watchInboundChannel.parse(told[0]).ok).toBe(true)
  })

  it('does not take her own recording for a meeting', async () => {
    const t = await watched()
    t.record(true)
    // A meeting application is open, and the microphone is in use: by her.
    t.watch.sense({ kind: 'meeting', camera: false, mic: true, app: true })
    t.watch.pass(10)
    expect(t.watch.texts()).toEqual([])
    expect(t.watch.quiets()).toEqual([])
    // The same microphone still in use after the recording is a meeting.
    t.record(false)
    t.watch.pass(10)
    expect(t.watch.texts()).toEqual(['……我先躲开。'])
  })

  it('keeps her own lines until you are recorded no more', async () => {
    const t = await watched()
    t.watch.host.battery(30, false)
    t.record(true)
    t.watch.host.battery(19, false)
    t.watch.pass(10)
    expect(t.watch.texts()).toEqual([])
    t.record(false)
    t.watch.pass(5)
    expect(t.watch.texts()).toHaveLength(1)
  })

  it('does a spoken command as a pick of her menu does, and says so when it cannot', async () => {
    const t = await listening('study\n')
    t.desks[0]!.events.onMessage({ v: 1, type: 'desk.running', items: ['study'] })
    const said = () => t.voices[0]!.sent.filter(message => message.type === 'voice.say')
    const events = () => t.desks[0]!.sent.filter(message => message.type === 'desk.event')
    t.hear({ type: 'listen.command', command: 'study:25' })
    expect(events().at(-1)).toEqual({ v: 1, type: 'desk.event', name: 'study-begin', minutes: 25 })
    expect(said()).toEqual([])
    t.hear({ type: 'listen.command', command: 'quit' })
    expect(said()).toMatchObject([{ text: '这个我做不了。' }])
    // Her ways to say it take turns, and one is picked by chance.
    const line = said()[0] as Extract<VoiceInbound, { type: 'voice.say' }>
    expect(new Japanese().all(line.text)).toContain(line.japanese)
  })
})

describe('main layer: the question for her processes (PRO-1470)', () => {
  it('answers with the background processes that the app tells', async () => {
    const t = await startReady()
    t.deps.backgroundProcesses = () => [{ pid: 5, name: 'natsume-body' }]
    const answer = await sendCommand(t.socketPath, { v: 1, type: 'stage-process' })
    expect(answer).toMatchObject([{ v: 1, processes: [{ pid: 5, name: 'natsume-body' }] }])
  })
})

describe('main layer: when she stops by herself (PRO-1469)', () => {
  async function hosted(options: SetupOptions = {}) {
    const t = await setup(options)
    const notices: unknown[] = []
    const wakeSocketPath = join(dirname(t.socketPath), 'natsume-wake.sock')
    const host = new LayerHost({ ...t.deps, wakeSocketPath, notify: notice => void notices.push(notice) })
    cleanups.push(() => host.dispose())
    const ready = () => t.win().fromStage({ v: 1, type: 'stage.ready' })
    /** Crashes of the renderer in a row. The fourth stops her. */
    const crash = (times: number) => {
      for (let i = 0; i < times; i += 1)
        t.win().rendererGone()
    }
    const standing = () => vi.waitFor(async () => void await stat(wakeSocketPath))
    const show = async () => {
      const reply = await sendCommand(wakeSocketPath, { v: 1, type: 'show' })
      t.clock.advance(0)
      return reply
    }
    return { ...t, host, notices, wakeSocketPath, ready, crash, standing, show }
  }

  async function hostedReady(options: SetupOptions = {}) {
    const t = await hosted(options)
    expect(await t.host.start()).toEqual({ started: true })
    t.ready()
    return t
  }

  it('tells once, after the page failed too often, how to call her back', async () => {
    const t = await hostedReady()
    t.crash(3)
    expect(t.notices).toEqual([])
    t.crash(1)
    await t.standing()
    await vi.waitFor(() => expect(t.notices).toEqual([STOPPED_NOTICE]))
    t.crash(1)
    t.clock.advance(60_000)
    await flush()
    expect(t.notices).toHaveLength(1)
    await expect(stat(t.socketPath)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does only `show` while stopped, and comes back with its failure count at zero', async () => {
    const t = await hostedReady()
    t.crash(4)
    await t.standing()
    expect(await sendCommand(t.wakeSocketPath, { v: 1, type: 'hide' })).toEqual([{ v: 1, ok: false, reason: 'not-ready' }])
    expect(await t.show()).toEqual([{ v: 1, ok: true }])
    await vi.waitFor(async () => void await stat(t.socketPath))
    await vi.waitFor(() => expect(t.windows).toHaveLength(5))
    await expect(stat(t.wakeSocketPath)).rejects.toMatchObject({ code: 'ENOENT' })
    t.ready()
    expect(t.win().visible).toBe(true)
    t.crash(3)
    expect(t.windows).toHaveLength(8)
    expect(t.notices).toHaveLength(1)
    t.crash(1)
    await vi.waitFor(() => expect(t.notices).toEqual([STOPPED_NOTICE, STOPPED_NOTICE]))
  })

  it('shows her after `show`, also when a kept setting had hidden her', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-layer-revive-'))
    cleanups.push(() => rm(folder, { recursive: true, force: true }))
    const statePath = join(folder, 'state.json')
    await writeFile(statePath, JSON.stringify({ file: { path: join(folder, 'settings.json') }, hidden: true }))
    const t = await hostedReady({
      moved: 'settings\n',
      settings: {
        statePath,
        checkAssets: async () => true,
        createWindow: () => ({ push: () => {}, beatStatus: () => {}, focus: () => {}, close: () => {} }),
        run: async () => ({ code: 44, stdout: '' }),
        get: async () => 200,
        cacheDir: join(folder, 'tts'),
        logsDir: join(folder, 'logs'),
        pickApp: async () => undefined,
      },
    })
    expect(t.win().visible).toBe(false)
    t.crash(4)
    await t.standing()
    await t.show()
    await vi.waitFor(() => expect(t.windows).toHaveLength(5))
    t.ready()
    await vi.waitFor(() => expect(t.win().visible).toBe(true))
  })

  it('tells once when the body process failed three times', async () => {
    const t = await hostedReady({ body: true })
    for (let index = 0; index < 3; index += 1) {
      t.children[index]?.events.onExit('1')
      t.clock.advance(200)
    }
    await t.standing()
    await vi.waitFor(() => expect(t.notices).toEqual([STOPPED_NOTICE]))
  })

  it('tells when the window cannot be made at the start', async () => {
    const t = await hosted({ failWindow: true })
    expect(await t.host.start()).toEqual({ started: false, reason: 'window-failed' })
    await vi.waitFor(() => expect(t.notices).toEqual([STOPPED_NOTICE]))
  })

  it('names the restart of AIRI when the socket for `show` cannot be opened', async () => {
    const openControl: typeof openControlSocket = options => options.path.endsWith('natsume-wake.sock')
      ? Promise.resolve({ ok: false, reason: 'listen-failed' })
      : openControlSocket(options)
    const t = await hostedReady({ openControl })
    t.crash(4)
    await vi.waitFor(() => expect(t.notices).toEqual([STOPPED_NO_WAKE_NOTICE]))
  })

  it('says nothing when it is stopped from outside, or the app quits', async () => {
    for (const stop of ['host', 'quit'] as const) {
      const t = await hostedReady()
      if (stop === 'host') {
        await t.host.dispose()
      }
      else {
        for (const listener of [...t.quitListeners])
          listener()
        await t.host.dispose()
      }
      t.clock.advance(60_000)
      expect(t.notices).toEqual([])
      await expect(stat(t.wakeSocketPath)).rejects.toMatchObject({ code: 'ENOENT' })
    }
  })

  it('says nothing for a closed window, which may have been you, and `show` still brings her back', async () => {
    const t = await hostedReady()
    t.win().closedByUser()
    await t.standing()
    expect(await t.show()).toEqual([{ v: 1, ok: true }])
    await vi.waitFor(() => expect(t.windows).toHaveLength(2))
    expect(t.notices).toEqual([])
  })

  it('closes the socket for `show` when the extension is stopped or the app quits after she stopped', async () => {
    for (const stop of ['host', 'quit'] as const) {
      const t = await hostedReady()
      t.crash(4)
      await t.standing()
      await vi.waitFor(() => expect(t.notices).toHaveLength(1))
      if (stop === 'quit') {
        for (const listener of [...t.quitListeners])
          listener()
      }
      await t.host.dispose()
      await expect(stat(t.wakeSocketPath)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(t.windows).toHaveLength(4)
    }
  })

  it('says once that she has no voice, or no longer watches the desktop, and stays', async () => {
    const t = await startReady({ moved: 'voice\nbattery\n' })
    const notices: unknown[] = []
    t.deps.notify = notice => void notices.push(notice)
    for (const [children, notice] of [[t.desks, PART_STOPPED_NOTICES.desk], [t.voices, PART_STOPPED_NOTICES.voice]] as const) {
      for (let i = 0; i < 3; i += 1) {
        children.at(-1)!.events.onExit('1')
        t.clock.advance(500)
      }
      expect(notices.splice(0)).toEqual([notice])
    }
    expect(t.layer.isStarted).toBe(true)
  })
})

describe('main layer: her size', () => {
  const notch = (delta: number) => ({ v: 1, type: 'body.scroll', windowId: 4242, delta, precise: false })
  const start = (extra: SetupOptions = {}) => startReady({ body: true, placement: true, screens: [WORK_AREA, SECOND], screenKeys: ['a', 'b'], ...extra })
  /** A frame of her on the Dock of a display, as the body sends it after it moved her there. */
  const standOn = (t: Fixture, seq: number, area: Rect) => {
    const bounds = t.win().bounds
    t.children[0]!.events.onMessage({ ...dockFrame(seq, area.x + 400), y: area.y + area.height - bounds.height })
    t.clock.advance(200)
  }
  const height = (scale: number) => windowSizeFor(scale).height
  const written = (t: Fixture, name: string) => t.writes.filter(write => write.path.endsWith(name)).at(-1)?.text

  it('changes by a scroll with ⌥ around her feet, and is kept once the scrolls stop', async () => {
    const t = await start()
    const before = t.win().bounds
    t.children[0]!.events.onMessage(notch(1))
    const after = t.win().bounds
    expect(after.height).toBe(height(1.04))
    expect(after.y + after.height).toBe(before.y + before.height)
    expect(Math.abs(after.x + after.width / 2 - (before.x + before.width / 2))).toBeLessThanOrEqual(0.5)
    waitForPlacement(t, 1)
    expect(written(t, 'placement.json')).toBe('{"v":1,"scale":1.04}\n')
  })

  it('tells the size of now, after a scroll and on another display', async () => {
    const t = await start({ sizesText: '{"v":1,"current":"a","screens":[{"screen":"b","scale":2}]}\n' })
    const asked = () => sendCommand(t.socketPath, { v: 1, type: 'size-state' })
    standOn(t, 1, WORK_AREA)
    t.children[0]!.events.onMessage(notch(1))
    expect(await asked()).toEqual([{ v: 1, ok: true, scale: 1.04, max: 1.73 }])
    t.clock.advance(500)
    standOn(t, 2, SECOND)
    expect(await asked()).toEqual([{ v: 1, ok: true, scale: 2, max: 2.076 }])
  })

  it('keeps her feet for a frame of the size before two changes', async () => {
    const t = await start()
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    const told = t.win().bounds
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.25 })
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    // The body still has the window of the size that it was told, and moves it 10 points to the left.
    t.children[0]!.events.onMessage({ ...dockFrame(1, told.x - 10), y: told.y })
    const after = t.win().bounds
    expect(after.height).toBe(height(1.5))
    expect(after.y + after.height).toBe(told.y + told.height)
    expect(Math.abs(after.x + after.width / 2 - (told.x - 10 + told.width / 2))).toBeLessThanOrEqual(0.5)
  })

  it('does not change for a scroll of another window, in the air, while held, or hidden', async () => {
    const t = await start()
    t.children[0]!.events.onMessage({ ...notch(1), windowId: 1 })
    t.children[0]!.events.onMessage(airFrame(1))
    t.children[0]!.events.onMessage(notch(1))
    standOn(t, 2, WORK_AREA)
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: 10, y: 10 })
    t.children[0]!.events.onMessage(notch(1))
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: 10, y: 10 })
    standOn(t, 3, WORK_AREA)
    await sendCommand(t.socketPath, { v: 1, type: 'hide' })
    t.children[0]!.events.onMessage(notch(1))
    expect(t.win().bounds.height).toBe(height(1))
  })

  it('has a size for each display, and an unplugged one leaves the size of the one that she goes to', async () => {
    const t = await start()
    standOn(t, 1, WORK_AREA)
    // A display that she was never on keeps the size of now.
    standOn(t, 2, SECOND)
    expect(t.win().bounds.height).toBe(height(1))
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    standOn(t, 3, WORK_AREA)
    expect(t.win().bounds.height).toBe(height(1))
    standOn(t, 4, SECOND)
    expect(t.win().bounds.height).toBe(height(1.5))
    // The second display is unplugged: the body takes her to the main one.
    t.screens.splice(1)
    standOn(t, 5, WORK_AREA)
    expect(t.win().bounds.height).toBe(height(1))
    waitForPlacement(t, 6)
    expect(written(t, 'screen-sizes.json')).toContain('{"screen":"b","scale":1.5}')
    // An older version reads what was written, with the place.
    const kept = await loadPlacement('/p', async () => written(t, 'placement.json')!)
    expect(kept).toMatchObject({ scale: 1, dockX: expect.any(Number), dockY: expect.any(Number) })
  })

  it('changes by a scroll while quiet, and over a full-screen window', async () => {
    const t = await start()
    await sendCommand(t.socketPath, { v: 1, type: 'quiet', on: true })
    t.children[0]!.events.onMessage(notch(1))
    expect(t.win().bounds.height).toBe(height(1.04))
    t.clock.advance(500)
    t.children[0]!.events.onMessage({ ...dockFrame(1, 400), fullscreen: true })
    t.children[0]!.events.onMessage(notch(1))
    expect(t.win().bounds.height).toBe(height(1.08))
  })

  it('does not resize her when you pick her up just after she came to a display', async () => {
    const t = await start({ sizesText: '{"v":1,"current":"a","screens":[{"screen":"b","scale":2}]}\n' })
    standOn(t, 1, WORK_AREA)
    t.children[0]!.events.onMessage({ ...dockFrame(2, SECOND.x + 400), y: SECOND.height - height(1) })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: SECOND.x + 500, y: 900 })
    t.clock.advance(400)
    expect(t.win().bounds.height).toBe(height(1))
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: SECOND.x + 500, y: 900 })
    standOn(t, 3, SECOND)
    expect(t.win().bounds.height).toBe(height(2))
  })

  it('takes the size of a display only once she rests there', async () => {
    const t = await start({ sizesText: '{"v":1,"current":"a","screens":[{"screen":"b","scale":2}]}\n' })
    standOn(t, 1, WORK_AREA)
    t.children[0]!.events.onMessage({ ...airFrame(2), x: SECOND.x + 400 })
    t.clock.advance(500)
    expect(t.win().bounds.height).toBe(height(1))
    standOn(t, 3, SECOND)
    expect(t.win().bounds.height).toBe(height(2))
  })

  it('starts with the size of an old placement.json, and of the file of the displays on another one', async () => {
    const old = await start({ placementText: '{"v":1,"scale":1.5,"dockX":200}' })
    standOn(old, 1, WORK_AREA)
    expect(old.win().bounds.height).toBe(height(1.5))
    const moved = await start({ placementText: '{"v":1,"scale":2,"dockX":200}', sizesText: '{"v":1,"current":"b","screens":[{"screen":"a","scale":0.75}]}\n' })
    standOn(moved, 1, WORK_AREA)
    expect(moved.win().bounds.height).toBe(height(0.75))
  })

  const BIG: Rect = { x: 1440, y: 0, width: 2560, height: 1440 }
  const bottom = (bounds: Rect) => bounds.y + bounds.height
  /** What the window was asked to take. The system of the test pushes a window down that would pass the menu bar. */
  const pushingDown = (t: Fixture) => {
    const win = t.win()
    const set = win.setBounds
    const asked: Rect[] = []
    win.setBounds = (bounds) => {
      asked.push({ ...bounds })
      set({ ...bounds, y: Math.max(30, bounds.y) })
    }
    return asked
  }
  /** Notches of the wheel that follow each other, as a quick scroll does. */
  const spin = (t: Fixture, delta: number, times: number, each: () => void) => {
    for (let i = 0; i < times; i++) {
      t.children[0]!.events.onMessage(notch(delta))
      t.clock.advance(40)
      t.children[0]!.events.onMessage({ v: 1, type: 'body.heartbeat', seq: 100 + i })
      each()
    }
    t.clock.advance(500)
  }

  // The old code let the window grow to 2, taller than the screen. The system then pushed it down, and her feet with it.
  it('stops at the largest size that fits below a menu bar, and keeps her feet on the way back (PRO-1648)', async () => {
    const area = { x: 0, y: 30, width: 1440, height: 870 }
    const t = await start({ screens: [area], screenKeys: ['a'] })
    const asked = pushingDown(t)
    const feet = bottom(t.win().bounds)
    const check = () => expect(bottom(t.win().bounds)).toBe(feet)
    spin(t, 1, 30, check)
    expect(t.win().bounds.height).toBe(height(1.673))
    expect(t.win().bounds.y).toBe(area.y)
    // At the top more scrolls move nothing.
    const moves = asked.length
    spin(t, 1, 5, check)
    expect(asked).toHaveLength(moves)
    spin(t, -1, 10, check)
    expect(t.win().bounds.height).toBeLessThan(height(1.673))
  })

  it('still reaches 2 on a screen of 1440 points', async () => {
    const t = await start({ screens: [TALL], screenKeys: ['a'] })
    spin(t, 1, 30, () => {})
    expect(t.win().bounds.height).toBe(height(2))
  })

  // Sitting high, the top of her window is above the screen at any size, and the system pushes it down. The old code
  // took the bottom edge of the pushed window for her feet, so the shrunk window stayed below the edge she sits on.
  it('keeps her on the edge that she sits on when the system has pushed the window down (PRO-1648)', async () => {
    const t = await start()
    const asked = pushingDown(t)
    t.children[0]!.events.onMessage(sitFrame(1, false))
    const edge = bottom(asked.at(-1)!)
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    expect(bottom(asked.at(-1)!)).toBe(edge)
    // What was asked for and where the window is are not the same.
    expect(t.win().bounds.y).toBe(30)
    expect(bottom(t.win().bounds)).toBeGreaterThan(edge)
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1 })
    expect(bottom(asked.at(-1)!)).toBe(edge)
    expect(bottom(t.win().bounds)).toBe(edge)
  })

  /** What the stage says of a body that it laid out in a window of this size: it fits her by the height, 2 points above the bottom. */
  const outlineFor = (size: { width: number, height: number }) => {
    const width = frameIn(size).width * 0.6
    const tall = size.height * 0.82
    return {
      v: 1,
      type: 'stage.figure',
      rect: { x: (size.width - width) / 2, y: size.height - 2 - tall, width, height: tall },
      size: { width: size.width, height: size.height },
    }
  }
  const worlds = (t: Fixture, child = 0) => t.children[child]!.sent.filter((message): message is Extract<BodyInbound, { type: 'body.world' }> => message.type === 'body.world')
  /** The room below the soles in what the body process is told. The floor of the body is that far below the ground. */
  const gapOf = (world: Extract<BodyInbound, { type: 'body.world' }>) => world.windowHeight - world.figure.y - world.figure.height

  /** The stage measures the body again after a new size, and the body process is told that size. */
  const tellSize = (t: Fixture) => {
    const { width, height } = t.win().bounds
    t.win().fromStage(outlineFor({ width, height }))
    expect(t.children[0]!.sent.filter(message => message.type === 'body.world').at(-1)).toMatchObject({ windowWidth: width, windowHeight: height })
  }

  // At a side of the screen the body moves her in, so a frame comes back after each size, and one can be late. The
  // old code took each frame for the size that was told last, so a frame of an earlier size moved her feet.
  it.each([
    ['left', -100],
    ['right', WORK_AREA.width - windowSizeFor(1).width + 100],
  ])('keeps her feet at the %s side for late frames of the sizes before (PRO-1652)', async (_side, x) => {
    const t = await start()
    const feet = bottom(t.win().bounds)
    tellSize(t)
    const sizes = [windowSizeFor(1)]
    let seq = 0
    const frameFor = (size: { width: number, height: number }) => {
      seq += 1
      t.children[0]!.events.onMessage({ ...dockFrame(seq, x), y: feet - size.height, size })
      expect(bottom(t.win().bounds)).toBe(feet)
      const { x: left, width } = t.win().bounds
      expect(Math.abs(left + width / 2 - (x + size.width / 2))).toBeLessThanOrEqual(0.5)
    }
    // A frame that comes before the change of the size.
    frameFor(sizes[0]!)
    for (const scale of [1.1, 1.25, 1.5]) {
      await sendCommand(t.socketPath, { v: 1, type: 'size', scale })
      expect(t.win().bounds.height).toBe(height(scale))
      tellSize(t)
      sizes.push(windowSizeFor(scale))
      // The size before the last one and the last one, each of them late, and then the new one twice.
      for (const size of [...sizes.slice(-3), sizes.at(-1)!])
        frameFor(size)
    }
    // While she is held no frame moves her.
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: 10, y: 10 })
    const held = t.win().bounds
    t.children[0]!.events.onMessage({ ...dockFrame(seq + 1, 500), size: sizes[0] })
    expect(t.win().bounds).toEqual(held)
  })

  // The window is not where it was asked to be, and the frame is of the size before.
  it('keeps her edge for a late frame when the system has pushed the window down (PRO-1652)', async () => {
    const t = await start()
    const asked = pushingDown(t)
    tellSize(t)
    const before = windowSizeFor(1)
    t.children[0]!.events.onMessage(sitFrame(1, false, { size: before }))
    const edge = bottom(asked.at(-1)!)
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    tellSize(t)
    t.children[0]!.events.onMessage(sitFrame(2, false, { x: 290, size: before }))
    expect(bottom(asked.at(-1)!)).toBe(edge)
    expect(asked.at(-1)!.x + asked.at(-1)!.width / 2).toBe(290 + before.width / 2)
    expect(t.win().bounds.y).toBe(30)
    expect(bottom(t.win().bounds)).toBeGreaterThan(edge)
  })

  // The outline of one size comes when the window has the next one. The old code told the body the new window with the
  // old outline: the room below her soles, and so the floor, was off, and then she eased back to it.
  it.each([
    ['grows', [1, 1.1, 1.25]],
    ['shrinks', [1.5, 1.25, 1.1]],
  ])('keeps her feet while she %s and the outlines come late, with the body that places her (PRO-1652)', async (_way, [first, next, last]) => {
    const t = await start()
    let eased = 0
    let seq = 0
    let told = 0
    const character = createCharacter({
      now: () => 0,
      after: () => {},
      // The loop runs in the air and while a place eases. Neither may happen here.
      every: () => {
        eased += 1
        return { stop: () => {} }
      },
      log: () => {},
      scanRate: () => {},
      emit: (frame: FrameOut) => {
        seq += 1
        t.children[0]!.events.onMessage({ v: 1, type: 'body.frame', seq, ...frame })
      },
    })
    /** Gives the body the worlds that it was sent. With the rates of the displays it eases, as on a Mac. */
    const run = () => {
      for (const world of worlds(t).slice(told)) {
        told += 1
        character.setWorld({ ...world, displayRates: [60] })
        expect(bottom(t.win().bounds)).toBe(WORK_AREA.height + 2)
      }
    }
    const resize = async (scale: number) => {
      await sendCommand(t.socketPath, { v: 1, type: 'size', scale })
      expect(t.win().bounds.height).toBe(height(scale))
    }
    await resize(first!)
    tellSize(t)
    run()
    await resize(next!)
    await resize(last!)
    for (const scale of [next!, last!]) {
      t.win().fromStage(outlineFor(windowSizeFor(scale)))
      run()
      expect(bottom(t.win().bounds)).toBe(WORK_AREA.height + 2)
    }
    expect(eased).toBe(0)
  })

  it.each(['a wake', 'a change of the screens', 'a restart of the body'])('tells the body an outline of the window of now after %s, before the stage has measured her (PRO-1652)', async (what) => {
    const t = await start()
    tellSize(t)
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 1.5 })
    const before = worlds(t).length
    if (what === 'a restart of the body') {
      t.children[0]!.events.onExit('1')
      t.clock.advance(200)
    }
    else {
      t.systemCallbacks[0]?.(what === 'a wake' ? 'wake' : 'screens')
    }
    const world = what === 'a restart of the body' ? worlds(t, 1).at(-1)! : worlds(t).slice(before).at(-1)!
    expect(world.windowHeight).toBe(height(1.5))
    expect(gapOf(world)).toBeCloseTo(2)
    expect(world.figure.height).toBeCloseTo(height(1.5) * 0.82)
  })

  // The system may give another size than the one that was asked for, and an older stage says none.
  it('does not wait for an outline of the size of the window, and passes on one without a size (PRO-1652)', async () => {
    const t = await start()
    t.win().fromStage(outlineFor({ width: 700, height: 600 }))
    expect(worlds(t).at(-1)).toMatchObject({ windowHeight: height(1) })
    expect(gapOf(worlds(t).at(-1)!)).toBeCloseTo(2)
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE })
    expect(worlds(t).at(-1)!.figure).toEqual(FIGURE)
  })

  it.each(['menu', 'Raycast'])('gives no larger size than fits from %s', async (from) => {
    const t = await start()
    const feet = bottom(t.win().bounds)
    if (from === 'menu') {
      t.win().fromStage({ v: 1, type: 'menu.open', x: 0, y: 0 })
      const { request } = t.children[0]!.sent.filter(message => message.type === 'body.menu-open').at(-1) as Extract<BodyInbound, { type: 'body.menu-open' }>
      t.children[0]!.events.onMessage({ v: 1, type: 'body.menu-result', request, windowId: 4242, action: { type: 'size', scale: 2 } })
    }
    else {
      await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 2 })
    }
    expect(t.win().bounds.height).toBe(height(1.73))
    expect(bottom(t.win().bounds)).toBe(feet)
    waitForPlacement(t, 1)
    expect(written(t, 'placement.json')).toContain('"scale":1.73')
  })

  it('starts smaller on a low screen with the size 2 kept, and gives it back on a tall one', async () => {
    const text = '{"v":1,"scale":2,"dockX":200}'
    const t = await start({ screens: [WORK_AREA, BIG], placementText: text })
    expect(t.win().bounds).toEqual(dockBounds(WORK_AREA, 1.73, 200 + frameShift(2, 1.73)))
    // Choosing more at the top changes nothing, and the file stays as it was.
    await sendCommand(t.socketPath, { v: 1, type: 'size', scale: 2 })
    waitForPlacement(t, 1)
    expect(written(t, 'placement.json')).toBeUndefined()
    standOn(t, 2, BIG)
    expect(t.win().bounds.height).toBe(height(2))
    standOn(t, 3, WORK_AREA)
    expect(t.win().bounds.height).toBe(height(1.73))
    waitForPlacement(t, 4)
    expect(written(t, 'placement.json')).toContain('"scale":2,')
    expect(written(t, 'screen-sizes.json')).toContain('{"screen":"a","scale":2}')
  })

  it('takes the room of her display again when the screen changes its height', async () => {
    const t = await start({ screens: [{ ...TALL }], screenKeys: ['a'], placementText: '{"v":1,"scale":2}' })
    expect(t.win().bounds.height).toBe(height(2))
    const change = (area: Rect, seq: number) => {
      t.screens[0] = area
      for (const callback of t.systemCallbacks)
        callback('screens')
      standOn(t, seq, area)
    }
    change({ ...WORK_AREA }, 1)
    expect(t.win().bounds.height).toBe(height(1.73))
    expect(bottom(t.win().bounds)).toBe(bottom(WORK_AREA))
    // Without the menu bar, as over a full-screen window, there is a little more room.
    change({ ...WORK_AREA, height: 930 }, 2)
    expect(t.win().bounds.height).toBe(height(1.788))
    change({ ...TALL }, 3)
    expect(t.win().bounds.height).toBe(height(2))
  })
})

describe('main layer: the count of use (PRO-1639)', () => {
  async function counting(options: SetupOptions = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-layer-usage-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }))
    const t = await startReady({ body: true, channel: true, listen: true, summon: true, chatWindows: 1, moved: 'voice\nsettings\nlisten\nbattery\n', ...options, usage: dir })
    const body = t.children[0]!
    const pick = (action: Record<string, unknown>) => {
      t.win().fromStage({ v: 1, type: 'menu.open', x: 0, y: 0 })
      const menu = body.sent.filter(message => message.type === 'body.menu-open').at(-1) as Extract<BodyInbound, { type: 'body.menu-open' }>
      body.events.onMessage({ v: 1, type: 'body.menu-result', request: menu.request, windowId: 4242, action })
    }
    /** Stops the layer, which writes what waits, and reads the file. */
    const counted = async () => {
      await t.layer.dispose()
      const text = await readFile(join(dir, 'usage.json'), 'utf8')
      const days = (JSON.parse(text) as { days: Record<string, Record<string, number>> }).days
      const sums: Record<string, number> = {}
      for (const counts of Object.values(days)) {
        for (const [name, count] of Object.entries(counts))
          sums[name] = (sums[name] ?? 0) + count
      }
      return sums
    }
    return { ...t, dir, body, pick, counted }
  }

  it.each(['chat', 'home', 'quiet', 'stay', 'forget', 'greet', 'settings', 'hide'] as const)('counts the pick %s of the menu of her body once', async (type) => {
    const t = await counting()
    t.pick({ type })
    const sums = await t.counted()
    expect(sums[`menu.${type}`]).toBe(1)
  })

  it('counts a size from the menu as the pick and as one change of size', async () => {
    const t = await counting()
    t.pick({ type: 'size', scale: 1.5 })
    t.pick({ type: 'size', scale: 2 })
    const sums = await t.counted()
    expect(sums).toMatchObject({ 'menu.size': 2, 'resize': 1 })
  })

  it('counts one run of scrolls with ⌥ as one change of size', async () => {
    const t = await counting()
    for (let i = 0; i < 3; i++) {
      t.body.events.onMessage({ v: 1, type: 'body.scroll', windowId: 4242, delta: 1, precise: false })
      t.clock.advance(100)
    }
    t.clock.advance(500)
    expect(await t.counted()).toEqual({ resize: 1 })
  })

  it('counts a command of Raycast once, and does nothing else for it', async () => {
    const t = await counting()
    for (const name of RAYCAST_COMMANDS)
      expect(await sendCommand(t.socketPath, { v: 1, type: 'used', name })).toEqual([{ v: 1, ok: true }])
    expect((await sendCommand(t.socketPath, { v: 1, type: 'used', name: 'a window title' }))[0]).toMatchObject({ ok: false })
    expect(await t.counted()).toEqual(Object.fromEntries(RAYCAST_COMMANDS.map(name => [`raycast.${name}`, 1])))
  })

  it('counts a tap on her head, a lift, and a seat that you gave her', async () => {
    const t = await counting()
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'head' })
    t.win().fromStage({ v: 1, type: 'body.tap', part: 'feet' })
    t.win().fromStage({ v: 1, type: 'stage.figure', rect: FIGURE, chin: 200 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'start', x: HOME.x + 40, y: HOME.y + 100 })
    t.win().fromStage({ v: 1, type: 'drag', phase: 'end', x: HOME.x + 40, y: HOME.y + 100 })
    t.body.events.onMessage(sitFrame(1, false))
    t.body.events.onMessage(sitFrame(2, true))
    expect(await t.counted()).toEqual({ pet: 1, lift: 1, sit: 1 })
  })

  it('counts talk, dictation, and a wake from the log of the listen process', async () => {
    const t = await counting()
    const log = (event: string, fields: Record<string, boolean | number>) => t.listens.at(-1)!.events.onMessage({ v: 1, type: 'listen.log', event, fields })
    log('recognized', { dictation: false, chars: 5 })
    // Into a field: both events come. Into the box to paste from: only the first.
    log('recognized', { dictation: true, chars: 5 })
    log('dictated', { chars: 5 })
    log('recognized', { dictation: true, chars: 5 })
    log('wake.hit', { n: 1 })
    expect(await t.counted()).toEqual({ talk: 1, dictation: 2, wake: 1 })
  })

  it('counts focus, reading of words, and a line that was said, held, or not said', async () => {
    const t = await counting()
    const watch = (message: Record<string, unknown>) => t.desks.at(-1)!.events.onMessage({ v: 1, ...message })
    watch({ type: 'desk.log', event: 'study-on', why: 'min=25' })
    watch({ type: 'desk.log', event: 'ocr', why: 'ok' })
    watch({ type: 'desk.log', event: 'hold', kind: 'greet', why: 'game' })
    watch({ type: 'desk.log', event: 'skip', kind: 'greet', why: 'meeting' })
    watch({ type: 'desk.say', kind: 'greet', text: '早。', voiced: false })
    expect(await t.counted()).toEqual({ 'focus': 1, 'ocr': 1, 'line.greet.held': 1, 'line.greet.skipped': 1, 'line.greet.said': 1 })
  })

  it('counts her greeting at a call of Raycast, and the line of an opened application', async () => {
    const t = await counting({ listen: false, moved: 'voice\napp-open\n' })
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    t.body.events.onMessage({ v: 1, type: 'body.app-watch', running: true })
    t.body.events.onMessage({ v: 1, type: 'body.panel', x: 720, y: 300 })
    t.body.events.onMessage({ v: 1, type: 'body.app-opened', name: 'Sentinel' })
    expect(await t.counted()).toEqual({ 'line.hail.said': 1, 'line.appOpen.said': 1 })
    expect(await readFile(join(t.dir, 'usage.json'), 'utf8')).not.toContain('Sentinel')
  })

  it('counts the minutes in which she moves to a beat, and no other', async () => {
    const t = await counting({ body: false, listen: false, summon: false, moved: 'voice\nmusic\n' })
    t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
    const watch = (message: Record<string, unknown>) => t.desks.at(-1)!.events.onMessage({ v: 1, ...message })
    /** `heard`: the watch process tells of a clear beat, else of none: no permission, or none to be found. */
    const minute = (heard: boolean) => {
      for (let i = 0; i < 120; i++) {
        t.clock.advance(500)
        watch({ type: 'desk.heartbeat' })
        t.voices[0]!.events.onMessage({ v: 1, type: 'voice.heartbeat' })
        if (i % 4 === 0)
          watch({ type: 'desk.beat', ...(heard ? { beat: { in: 200, period: 600, accent: 0.1, size: 1 } } : {}) })
      }
    }
    watch({ type: 'desk.running', items: ['music'] })
    minute(false)
    // A song with no beat.
    watch({ type: 'desk.music', event: 'start' })
    minute(false)
    minute(false)
    minute(true)
    minute(true)
    watch({ type: 'desk.music', event: 'stop' })
    minute(false)
    // osu! waits at the choice of a song, and the beat of its music is heard.
    watch({ type: 'desk.osu', screen: 'select', move: true })
    minute(true)
    minute(true)
    expect(await t.counted()).toEqual({ music: 2 })
  })

  it('counts a question, and the chat window', async () => {
    const t = await counting()
    await readyChannel(t)
    const client = connect(t.socketPath)
    cleanups.push(async () => void client.destroy())
    client.write(`${JSON.stringify({ v: 1, type: 'ask', protocol: 1, text: '只是一个问题' })}\n`)
    await new Promise(resolve => client.once('data', resolve))
    await sendCommand(t.socketPath, { v: 1, type: 'open-chat' })
    const sums = await t.counted()
    expect(sums).toEqual({ ask: 1, chat: 1 })
    expect(await readFile(join(t.dir, 'usage.json'), 'utf8')).not.toContain('问题')
  })

  it('counts the window of the settings and a preview, and clears and switches from the window', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'natsume-layer-usage-'))
    const folder = await mkdtemp(join(tmpdir(), 'natsume-layer-usage-settings-'))
    cleanups.push(() => rm(dir, { recursive: true, force: true }), () => rm(folder, { recursive: true, force: true }))
    await writeFile(join(folder, 'settings.json'), '{}')
    const page = { message: (_message: unknown) => {}, states: [] as Array<{ usage?: { on: boolean, used: Array<{ label: string, n: number }> } }> }
    const t = await startReady({
      usage: dir,
      moved: 'settings\n',
      settings: {
        statePath: join(folder, 'state.json'),
        prefsDir: folder,
        checkAssets: async () => true,
        createWindow: (handlers) => {
          page.message = handlers.message
          return { push: state => void page.states.push(state), beatStatus: () => {}, focus: () => {}, close: () => {} }
        },
        run: async () => ({ code: 44, stdout: '' }),
        get: async () => 200,
        cacheDir: join(folder, 'tts'),
        logsDir: join(folder, 'logs'),
        pickApp: async () => undefined,
      },
    })
    await sendCommand(t.socketPath, { v: 1, type: 'open-settings' })
    await sendCommand(t.socketPath, { v: 1, type: 'open-settings' })
    page.message({ type: 'preview', act: 'play', name: 'action.nod' })
    page.message({ type: 'ready' })
    await vi.waitFor(() => expect(page.states.at(-1)?.usage?.used).toEqual([{ label: '设置打开', n: 1 }, { label: '动作预览', n: 1 }]))
    page.message({ type: 'usage', act: 'clear' })
    await vi.waitFor(() => expect(page.states.at(-1)?.usage?.used).toEqual([]))
    page.message({ type: 'usage', act: 'on', v: false })
    await vi.waitFor(() => expect(page.states.at(-1)?.usage?.on).toBe(false))
  })
})

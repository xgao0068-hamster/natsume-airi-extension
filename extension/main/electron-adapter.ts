import type * as ElectronModule from 'electron'

import type { AiriChatMode, ChatFill } from './airi-chat'
import type { SessionGuardState } from './airi-session-guard'
import type { AiriChatState, BodyInbound } from '../shared'
import type { ListenInbound } from '../listen/messages'
import type { VoiceInbound } from '../voice/messages'
import type { WatchInbound } from '../watch/messages'
import type { SocketLike } from './channel-client'
import type { OfficialProbe } from './airi-check'
import type { MainLayerDeps } from './main-layer'
import type { HostDeps } from './revive'
import type { SettingsWindow } from './settings'
import type { OfficialWindow } from './official-windows'
import type { StageWindowPort } from './stage-window'
import type { ChildEvents, ChildHandle } from './supervisor'
import { access, mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

import { AIRI_CHAT_STATES } from '../shared'
import { runProgram } from '../settings/run'
import { KEY_SERVICES } from '../settings/panel'
import { createGit } from '../sync/git'
import { switchedOff } from '../sync/schedule'
import { logsDirectory } from './local-log'
import { systemClock } from './ports'
import { fillAiriChatComposer, focusAiriChatComposer, hasAiriChatComposer, prepareAiriChat } from './airi-chat'
import { officialVoiceReader, probeAiriChatStores, readAiriChatState } from './airi-chat-state'
import { installSessionGuard, removeSessionGuard } from './airi-session-guard'
import { utilityChildHandle } from './body-child'
import { countAnimationFrames, FRAMES_COUNT_MS, FRAMES_SETTLE_MS } from './official-frames'
import { chatRoute, isChatUrl, pickChatWindow } from './official-windows'
import { STAGE_WINDOW_OPTIONS } from './stage-window'
import { screenSpots } from './screen-size'

/**
 * The only file that calls Electron. It turns Electron objects into the small interfaces
 * that the rest of the main layer uses. It holds no logic that needs a test: each function
 * is a thin call. What it does on a real machine is on the black-box list.
 *
 * The `electron` module comes in as an argument. The entry file loads it with a dynamic
 * `import()` inside `setup`, so a plain Node process can import the entry without Electron.
 */

type Electron = typeof ElectronModule

/** The IPC channel names. The prefix keeps them apart from the official channels. */
export const STAGE_TO_MAIN = 'natsume:stage:to-main'
export const MAIN_TO_STAGE = 'natsume:stage:to-stage'
/** The same name is in `extension/settings/preload.cjs`. */
export const SETTINGS_TO_MAIN = 'natsume:settings:to-main'

const STAGE_PARTITION = STAGE_WINDOW_OPTIONS.webPreferences.partition

export interface AdapterPaths {
  /** The folder of the built entry file. The stage page and the body script are next to it. */
  extensionDir: string
}

export function supportDirectory(): string {
  return join(homedir(), 'Library', 'Application Support', 'natsume')
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  }
  catch {
    return false
  }
}

function channelPort(): number | undefined {
  const value = Number.parseInt(process.env.SERVER_CHANNEL_PORT ?? '', 10)
  return Number.isInteger(value) && value > 0 && value < 65_536 ? value : undefined
}

/** The number of the window in the window list of the system. Electron gives it as `window:<number>:0`. */
export function parseMediaSourceId(source: string): number | undefined {
  const match = /^window:(\d{1,10}):\d+$/.exec(source)
  if (!match?.[1])
    return undefined
  const value = Number.parseInt(match[1], 10)
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function nativeWindowId(window: ElectronModule.BrowserWindow): number | undefined {
  try {
    return parseMediaSourceId(window.getMediaSourceId())
  }
  catch {
    return undefined
  }
}

function wrapStageWindow(electron: Electron, window: ElectronModule.BrowserWindow, onOwnId: (id: number) => void): StageWindowPort {
  const { ipcMain } = electron
  const contents = window.webContents
  const id = window.id
  let sendPanel: ((message: Extract<BodyInbound, { type: 'body.input-panel' }>) => void) | undefined
  let ignore = true
  let inputWindowId: number | undefined
  function syncInputPanel(): void {
    if (!sendPanel || window.isDestroyed())
      return
    inputWindowId ??= nativeWindowId(window)
    if (inputWindowId === undefined)
      return
    const bounds = window.isVisible() ? window.getBounds() : undefined
    sendPanel({ v: 1, type: 'body.input-panel', windowId: inputWindowId, bounds, ignore })
  }
  onOwnId(id)
  return {
    id,
    nativeId: () => inputWindowId ?? nativeWindowId(window),
    processId: () => window.isDestroyed() ? undefined : contents.getOSProcessId(),
    capture: async () => {
      if (window.isDestroyed() || !window.isVisible())
        return undefined
      const image = await contents.capturePage()
      return image.isEmpty() ? undefined : image.toPNG()
    },
    isDestroyed: () => window.isDestroyed(),
    isVisible: () => window.isVisible(),
    getBounds: () => window.getBounds(),
    setBounds: (bounds) => {
      window.setBounds(bounds)
      syncInputPanel()
    },
    showInactive: () => {
      window.showInactive()
      syncInputPanel()
    },
    hide: () => {
      window.hide()
      syncInputPanel()
    },
    setIgnoreMouse: (value) => {
      ignore = value
      if (sendPanel)
        syncInputPanel()
      else
        window.setIgnoreMouseEvents(value, { forward: true })
    },
    useInputPanel: (send) => {
      sendPanel = send
      window.setIgnoreMouseEvents(true, { forward: true })
      // Give the panel process time to start while the stage page loads.
      syncInputPanel()
    },
    postToStage: json => contents.send(MAIN_TO_STAGE, json),
    // At once, and off the screen first. `close()` asks the page first, and a page whose renderer is gone or
    // hangs may never answer, so its window would stay where she was.
    close: () => {
      if (window.isDestroyed())
        return
      window.hide()
      syncInputPanel()
      window.destroy()
    },
    onStageMessage: (callback) => {
      const listener = (event: ElectronModule.IpcMainEvent, raw: unknown): void => {
        // Only the page of this window may speak. A message from any other page is dropped.
        if (event.sender !== contents)
          return
        callback(raw)
      }
      ipcMain.on(STAGE_TO_MAIN, listener)
      window.once('closed', () => ipcMain.removeListener(STAGE_TO_MAIN, listener))
    },
    onRendererGone: callback => contents.on('render-process-gone', () => callback()),
    onClosed: callback => window.once('closed', () => callback()),
  }
}

export function createElectronDeps(electron: Electron, paths: AdapterPaths): Omit<HostDeps, 'clock' | 'logger'> {
  const { app, BrowserWindow, powerMonitor, screen, session, utilityProcess } = electron
  const support = supportDirectory()
  const stageHtml = join(paths.extensionDir, 'stage', 'index.html')
  const stagePreload = join(paths.extensionDir, 'stage', 'preload.cjs')
  const bodyScript = join(paths.extensionDir, 'body.mjs')
  const voiceScript = join(paths.extensionDir, 'voice.mjs')
  const watchScript = join(paths.extensionDir, 'watch.mjs')
  const listenScript = join(paths.extensionDir, 'listen.mjs')
  const listenFiles = join(support, 'listen-files.json')
  const windowHelper = join(paths.extensionDir, 'natsume-windows')
  const senseHelper = join(paths.extensionDir, 'natsume-sense')
  const playerHelper = join(paths.extensionDir, 'natsume-play')
  const voiceSettings = join(support, 'voice.json')
  /** A small file of the extension, which only you can read. */
  const writePrivate = async (path: string, text: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, text, { mode: 0o600 })
  }
  const ownIds = new Set<number>()

  function createStageWindow(bounds: { x: number, y: number, width: number, height: number }): StageWindowPort {
    const stageSession = session.fromPartition(STAGE_PARTITION)
    // The stage asks for nothing: no camera, no microphone, no notification.
    stageSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    stageSession.setPermissionCheckHandler(() => false)

    const window = new BrowserWindow({
      ...STAGE_WINDOW_OPTIONS,
      ...bounds,
      webPreferences: { ...STAGE_WINDOW_OPTIONS.webPreferences, preload: stagePreload },
    })
    // Keep the panel above the app on each Space without transforming AIRI's process type.
    window.setAlwaysOnTop(true, 'floating')
    window.setIgnoreMouseEvents(true, { forward: true })
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    window.webContents.on('will-navigate', event => event.preventDefault())
    window.once('closed', () => ownIds.delete(window.id))
    void window.loadFile(stageHtml).catch(() => {
      // A failed load leaves the window hidden. The stage never says it is ready, and the main layer logs that.
    })
    return wrapStageWindow(electron, window, id => ownIds.add(id))
  }

  const settingsPage = join(paths.extensionDir, 'settings', 'settings.html')
  const settingsPreload = join(paths.extensionDir, 'settings', 'preload.cjs')

  /** The window of the settings. It is made when you ask for it, and nothing of it is left when you close it. */
  function createSettingsWindow(handlers: { message: (message: unknown) => void, closed: () => void }): SettingsWindow {
    const settingsSession = session.fromPartition('natsume-settings')
    settingsSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
    settingsSession.setPermissionCheckHandler(() => false)
    const window = new BrowserWindow({
      width: 920,
      height: 680,
      minWidth: 760,
      minHeight: 480,
      // Not "AIRI": that is the title by which the character window of the official app is found.
      title: '夏目设置',
      show: false,
      webPreferences: {
        preload: settingsPreload,
        partition: 'natsume-settings',
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
      },
    })
    const id = window.id
    const contents = window.webContents
    ownIds.add(id)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('will-navigate', event => event.preventDefault())
    window.on('page-title-updated', event => event.preventDefault())
    const listener = (event: ElectronModule.IpcMainEvent, message: unknown): void => {
      if (event.sender === contents)
        handlers.message(message)
    }
    electron.ipcMain.on(SETTINGS_TO_MAIN, listener)
    window.once('closed', () => {
      electron.ipcMain.removeListener(SETTINGS_TO_MAIN, listener)
      ownIds.delete(id)
      handlers.closed()
    })
    window.once('ready-to-show', () => window.show())
    // A page that is gone leaves a blank window with no stop button: close it, so that `closed` is heard.
    contents.on('render-process-gone', () => window.destroy())
    void window.loadFile(settingsPage).catch(() => window.destroy())
    // A delayed page load must not roll back a newer beat update.
    let beatRevision = 0
    return {
      push: (state) => {
        if (!window.isDestroyed())
          void contents.executeJavaScript(`window.settings && window.settings.load(${JSON.stringify(state)}, ${++beatRevision})`).catch(() => undefined)
      },
      beatStatus: (status) => {
        if (!window.isDestroyed())
          void contents.executeJavaScript(`window.settings && window.settings.beatStatus(${JSON.stringify(status)}, ${++beatRevision})`).catch(() => undefined)
      },
      focus: () => {
        if (window.isDestroyed())
          return
        app.focus({ steal: true })
        if (window.isMinimized())
          window.restore()
        window.show()
        window.focus()
      },
      close: () => {
        if (!window.isDestroyed())
          window.close()
      },
    }
  }

  /** Asks for an application and gives its bundle id. */
  async function pickApp(): Promise<string | undefined> {
    const picked = await electron.dialog.showOpenDialog({ defaultPath: '/Applications', properties: ['openFile'], filters: [{ name: '应用', extensions: ['app'] }] })
    const chosen = picked.filePaths[0]
    if (picked.canceled || !chosen)
      return undefined
    const read = await runProgram('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', join(chosen, 'Contents', 'Info.plist')])
    return read.code === 0 ? read.stdout.trim() || undefined : undefined
  }

  /** When each window of the official app had the focus last, as a count. */
  const focusOrder = new Map<number, number>()
  let focusCount = 0

  let mainPage: ElectronModule.BrowserWindow | undefined

  /**
   * The official main window: the character page that leads the synced state and takes the channel input. It is
   * known by the path of its page and `synced-leader=true`, and is kept until it is closed. The route is not
   * looked at, because the full screen mode of the official app changes it inside this page. The folder of the
   * bundle is not looked at either: after an update of the pages alone, the official app loads them from its
   * user data.
   */
  function mainPageWindow(): ElectronModule.BrowserWindow | undefined {
    if (!mainPage || mainPage.isDestroyed()) {
      mainPage = BrowserWindow.getAllWindows().find((window) => {
        if (window.isDestroyed() || ownIds.has(window.id))
          return false
        const url = URL.parse(window.webContents.getURL())
        return url?.protocol === 'file:' && url.pathname.endsWith('/renderer/index.html')
          && url.searchParams.get('synced-leader') === 'true'
      })
    }
    return mainPage
  }

  /** Puts a window of the official app in front of the user. */
  function bringToFront(window: ElectronModule.BrowserWindow): void {
    if (window.isMinimized())
      window.restore()
    // The floating chat window is a child of the character window while it has no focus. Showing a child can
    // bring its parent back, and the parent is the window that is hidden here. The official app lets the chat
    // go from its parent on focus too.
    if (window.getParentWindow())
      window.setParentWindow(null)
    window.show()
    app.focus({ steal: true })
    window.focus()
    window.moveTop()
  }

  /** Counts the frames of the page of an official window. Only a number comes back, within the time limit. */
  async function countWindowFrames(window: ElectronModule.BrowserWindow): Promise<number | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // A hidden page runs its timers late, up to a second each.
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), FRAMES_SETTLE_MS + FRAMES_COUNT_MS + 3000)
      })
      const script = `(${countAnimationFrames.toString()})(${FRAMES_SETTLE_MS}, ${FRAMES_COUNT_MS})`
      const frames: unknown = await Promise.race([window.webContents.executeJavaScript(script), late])
      return typeof frames === 'number' && Number.isFinite(frames) ? frames : undefined
    }
    catch {
      return undefined
    }
    finally {
      clearTimeout(timer)
    }
  }

  function listOfficialWindows(route?: string): readonly OfficialWindow[] {
    return BrowserWindow.getAllWindows()
      .filter(window => !ownIds.has(window.id) && !window.isDestroyed()
        && (route === undefined || chatRoute(window.webContents.getURL()) === route))
      .map<OfficialWindow>(window => ({
        id: window.id,
        isVisible: () => window.isVisible(),
        isMainPage: () => window === mainPageWindow(),
        isChatPage: () => isChatUrl(window.webContents.getURL()),
        isFocused: () => window.isFocused(),
        focusedAt: () => focusOrder.get(window.id),
        bringToFront: () => bringToFront(window),
        hide: () => window.hide(),
        show: () => window.show(),
        showInactive: () => window.showInactive(),
        getOpacity: () => window.getOpacity(),
        setOpacity: opacity => window.setOpacity(opacity),
        getBounds: () => window.getBounds(),
        setBounds: bounds => window.setBounds(bounds),
        countFrames: () => countWindowFrames(window),
        isDestroyed: () => window.isDestroyed(),
      }))
  }

  const rendererUrl = (): URL => pathToFileURL(join(app.getAppPath(), 'out', 'bundle', 'renderer', 'index.html'))

  /** Puts the session guard into the official main page, also after a reload. */
  function guardOfficialSession(report: (state: SessionGuardState | 'failed') => void): () => void {
    const watched = new Map<ElectronModule.BrowserWindow, () => void>()
    let stopped = false
    const install = (window: ElectronModule.BrowserWindow): void => {
      if (stopped || window !== mainPageWindow())
        return
      void window.webContents.executeJavaScript(`(${installSessionGuard.toString()})()`).then(
        (state: SessionGuardState) => {
          if (!stopped)
            report(state)
        },
        () => {
          if (!stopped)
            report('failed')
        },
      )
    }
    const watch = (window: ElectronModule.BrowserWindow): void => {
      if (window.isDestroyed())
        return
      const loaded = (): void => install(window)
      window.webContents.on('did-finish-load', loaded)
      watched.set(window, loaded)
      window.once('closed', () => watched.delete(window))
      install(window)
    }
    const created = (_event: ElectronModule.Event, window: ElectronModule.BrowserWindow): void => watch(window)
    BrowserWindow.getAllWindows().forEach(watch)
    app.on('browser-window-created', created)
    return () => {
      stopped = true
      app.removeListener('browser-window-created', created)
      for (const [window, loaded] of watched) {
        if (window.isDestroyed())
          continue
        window.webContents.removeListener('did-finish-load', loaded)
        if (window === mainPageWindow())
          void window.webContents.executeJavaScript(`(${removeSessionGuard.toString()})()`).catch(() => undefined)
      }
      watched.clear()
    }
  }

  /** Reads the state in the official main page. Only a word of the list comes back, within the time limit. */
  async function readOfficialChatState(): Promise<AiriChatState> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const main = mainPageWindow()
      if (!main)
        return 'unknown'
      // Shorter than the wait of the sender for the answer line.
      const late = new Promise<'unknown'>((resolve) => {
        timer = setTimeout(() => resolve('unknown'), 1200)
      })
      const state: unknown = await Promise.race([main.webContents.executeJavaScript(`(${readAiriChatState.toString()})()`), late])
      return AIRI_CHAT_STATES.find(word => word === state) ?? 'unknown'
    }
    catch {
      return 'unknown'
    }
    finally {
      clearTimeout(timer)
    }
  }

  /** Reads in the official main page whether the official voice is on. Only a fixed word comes back. */
  async function readOfficialVoice(): Promise<'on' | 'off' | 'unknown'> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const main = mainPageWindow()
      if (!main)
        return 'unknown'
      const late = new Promise<'unknown'>((resolve) => {
        timer = setTimeout(() => resolve('unknown'), 1200)
      })
      const word: unknown = await Promise.race([main.webContents.executeJavaScript(`(${officialVoiceReader(app.getVersion()).toString()})()`), late])
      return word === 'on' || word === 'off' ? word : 'unknown'
    }
    catch {
      return 'unknown'
    }
    finally {
      clearTimeout(timer)
    }
  }

  /** Runs a script in a page for the self-check. Without an answer in time, or with an error, there is none. */
  async function readPage(window: ElectronModule.BrowserWindow, script: string): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      // The request for the chat button has its own limit of 1.5 s, which ends first.
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 3000)
      })
      return await Promise.race([window.webContents.executeJavaScript(script), late])
    }
    catch {
      return undefined
    }
    finally {
      clearTimeout(timer)
    }
  }

  const officialProbe: OfficialProbe = {
    mainWindow: () => {
      const main = mainPageWindow()
      return main && { id: main.id, visible: main.isVisible() }
    },
    chatStores: async () => {
      const main = mainPageWindow()
      const state = main && await readPage(main, `(${probeAiriChatStores.toString()})()`)
      return state === 'ok' || state === 'bad' ? state : 'loading'
    },
    voice: readOfficialVoice,
    chatMode: async () => {
      const main = mainPageWindow()
      const mode = main && await readPage(main, `(${prepareAiriChat.toString()})(false)`)
      return typeof mode === 'string' ? mode : false
    },
    chatWindow: async (mode) => {
      const route = mode === 'floating' ? 'chat-floating' : 'chat'
      // A chat window that was just made may still load and draw.
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const chat = pickChatWindow(listOfficialWindows(route))
        const window = chat && BrowserWindow.fromId(chat.id)
        if (window && await readPage(window, `(${hasAiriChatComposer.toString()})()`) === true)
          return 'ok'
        await delay(300)
      }
      const chat = pickChatWindow(listOfficialWindows(route))
      const window = chat && BrowserWindow.fromId(chat.id)
      return window && window.webContents.isLoading() ? 'unknown' : 'bad'
    },
  }

  async function openOfficialChat(current: () => boolean, activateHost: () => void): Promise<boolean> {
    const renderer = rendererUrl()
    const character = mainPageWindow()
    let mode: AiriChatMode | undefined
    if (character) {
      const prepared = await character.webContents.executeJavaScript(`(${prepareAiriChat.toString()})()`).catch(() => false)
      if (prepared !== 'legacy' && prepared !== 'floating')
        return false
      mode = prepared
    }
    const route = mode === 'floating' ? 'chat-floating' : mode === 'legacy' ? 'chat' : undefined
    for (let attempt = 0; attempt < 2 && current(); attempt += 1) {
      const chat = pickChatWindow(listOfficialWindows(route))
      if (!chat)
        return false
      if (!chat.isVisible() || !chat.isFocused?.()) {
        chat.bringToFront?.()
        activateHost()
      }
      // Unfolding the floating chat can show its parent. On macOS the parent's hide event takes
      // about 300 ms, and AIRI then hides the chat even if it has already detached on focus.
      // Give that event time to arrive, then retry the same route if it overtook the show.
      await delay(mode === 'legacy' ? 160 : 400)
      if (!current() || chat.isDestroyed() || !chat.isVisible() || !chat.isFocused?.())
        continue

      const window = BrowserWindow.fromId(chat.id)
      const url = window && URL.parse(window.webContents.getURL())
      if (window && url && url.protocol === renderer.protocol && url.pathname === renderer.pathname && chatRoute(url.hash) === 'chat-floating')
        await window.webContents.executeJavaScript(focusAiriChatComposer).catch(() => undefined)
      if (current() && !chat.isDestroyed() && chat.isVisible() && chat.isFocused?.())
        return true
    }
    return false
  }

  /** Puts a question into the chat box of the official chat window that is open, without sending it. */
  async function fillOfficialChat(text: string): Promise<ChatFill> {
    const renderer = rendererUrl()
    // The window that was just opened may still draw its chat box.
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const chats = listOfficialWindows().filter(window => window.isChatPage() && window.isVisible())
      const chat = pickChatWindow(chats)
      const window = chat && BrowserWindow.fromId(chat.id)
      const url = window && URL.parse(window.webContents.getURL())
      if (window && url && url.protocol === renderer.protocol && url.pathname === renderer.pathname) {
        const result: unknown = await window.webContents.executeJavaScript(`(${fillAiriChatComposer.toString()})(${JSON.stringify(text)})`).catch(() => 'missing')
        if (result === 'filled' || result === 'draft')
          return result
      }
      await delay(200)
    }
    return 'missing'
  }

  /** Calls the callback when a window of the app is shown, also a window that is made later. */
  function watchOfficialWindows(callback: () => void): () => void {
    const watched = new Map<ElectronModule.BrowserWindow, () => void>()
    const shown = (): void => callback()
    const watch = (window: ElectronModule.BrowserWindow): void => {
      const id = window.id
      const focused = (): void => {
        focusOrder.set(id, ++focusCount)
      }
      if (window.isFocused())
        focused()
      window.on('show', shown)
      window.on('focus', focused)
      watched.set(window, focused)
      window.once('closed', () => {
        watched.delete(window)
        focusOrder.delete(id)
      })
    }
    const created = (_event: ElectronModule.Event, window: ElectronModule.BrowserWindow): void => watch(window)
    BrowserWindow.getAllWindows().forEach(watch)
    app.on('browser-window-created', created)
    return () => {
      app.removeListener('browser-window-created', created)
      for (const [window, focused] of watched) {
        if (window.isDestroyed())
          continue
        window.removeListener('show', shown)
        window.removeListener('focus', focused)
      }
      watched.clear()
    }
  }

  const spawnBody = (events: ChildEvents): ChildHandle =>
    utilityChildHandle(utilityProcess.fork(bodyScript, [], { serviceName: 'natsume-body', stdio: 'ignore' }), events)

  const watchPower: NonNullable<NonNullable<MainLayerDeps['desk']>['watchPower']> = (callback) => {
    const events = [
      ['lock-screen', 'lock'],
      ['unlock-screen', 'unlock'],
      ['suspend', 'suspend'],
      ['resume', 'resume'],
      ['on-ac', 'power'],
      ['on-battery', 'power'],
    ] as const
    const listeners = events.map(([name, event]) => {
      const listener = (): void => callback(event)
      powerMonitor.on(name as 'resume', listener)
      return [name, listener] as const
    })
    return () => {
      for (const [name, listener] of listeners)
        powerMonitor.removeListener(name as 'resume', listener)
    }
  }

  const deps: Omit<HostDeps, 'clock' | 'logger'> = {
    socketPath: join(support, 'natsume.sock'),
    wakeSocketPath: join(support, 'natsume-wake.sock'),
    readText: path => readFile(path, 'utf8'),
    checkAssets: async () => ({
      stage: await exists(stageHtml) && await exists(stagePreload),
      body: await exists(bodyScript),
    }),
    createStageWindow,
    // The names that `utilityProcess.fork` got as `serviceName`. Nothing else of the app is passed on.
    backgroundProcesses: () => app.getAppMetrics().flatMap(({ pid, name }) => name?.startsWith('natsume-') ? [{ pid, name }] : []),
    display: {
      getCursor: () => screen.getCursorScreenPoint(),
      getWorkArea: () => screen.getPrimaryDisplay().workArea,
      getWorkAreas: () => screen.getAllDisplays().map(display => display.workArea),
      getDisplayBounds: () => screen.getAllDisplays().map(display => display.bounds),
      getDisplayRates: () => screen.getAllDisplays().map(display => display.displayFrequency),
      getScreens: () => screenSpots(screen.getAllDisplays()),
    },
    listOfficialWindows,
    openOfficialChat,
    fillOfficialChat,
    readOfficialChatState,
    officialProbe,
    guardOfficialSession,
    watchOfficialWindows,
    onQuit: (callback) => {
      app.once('before-quit', callback)
      return () => {
        app.removeListener('before-quit', callback)
      }
    },
    spawnBody,
    voice: {
      checkAssets: async () => await exists(voiceScript) && await exists(playerHelper),
      spawn: events => utilityChildHandle<VoiceInbound>(utilityProcess.fork(voiceScript, [], { serviceName: 'natsume-voice', stdio: 'ignore' }), events),
      settings: {
        read: () => readFile(voiceSettings, 'utf8'),
        write: async (text) => {
          await mkdir(dirname(voiceSettings), { recursive: true, mode: 0o700 })
          await writeFile(voiceSettings, text, { mode: 0o600 })
        },
      },
    },
    desk: {
      checkAssets: async () => await exists(watchScript) && await exists(windowHelper) && await exists(senseHelper),
      spawn: (events) => {
        const child = utilityProcess.fork(watchScript, [], { serviceName: 'natsume-watch', stdio: 'ignore' })
        const handle = utilityChildHandle<WatchInbound>(child, events)
        return {
          ...handle,
          stop: () => {
            // Let the watcher close its capture stream before its parent-exit guard fires.
            const pid = child.pid
            if (!pid || pid <= 0)
              return handle.kill()
            const fallback = setTimeout(handle.kill, 6000)
            child.once('exit', () => clearTimeout(fallback))
            process.kill(pid, 'SIGTERM')
          },
        }
      },
      watchPower,
      watchScreens: (callback) => {
        const report = (): void => callback(screen.getAllDisplays().map(display => display.id))
        screen.on('display-added', report)
        screen.on('display-removed', report)
        report()
        return () => {
          screen.removeListener('display-added', report)
          screen.removeListener('display-removed', report)
        }
      },
    },
    listen: {
      checkAssets: async () => await exists(listenScript),
      spawn: events => utilityChildHandle<ListenInbound>(utilityProcess.fork(listenScript, [], { serviceName: 'natsume-listen', stdio: 'ignore' }), events),
      files: {
        read: () => readFile(listenFiles, 'utf8'),
        write: async (text) => {
          await mkdir(dirname(listenFiles), { recursive: true, mode: 0o700 })
          await writeFile(listenFiles, text, { mode: 0o600 })
        },
      },
      watchPower,
      reduceMotion: () => electron.systemPreferences.getAnimationSettings().prefersReducedMotion,
    },
    settings: {
      statePath: join(support, 'settings-state.json'),
      checkAssets: async () => await exists(settingsPage) && await exists(settingsPreload),
      createWindow: createSettingsWindow,
      run: runProgram,
      // `net.fetch` goes through the proxy of the system, as her voice does. The global `fetch` does not.
      get: async (url, headers) => (await electron.net.fetch(url, { headers, signal: AbortSignal.timeout(20_000) })).status,
      cacheDir: join(homedir(), 'Library', 'Caches', 'zhimo-natsume', 'tts'),
      logsDir: logsDirectory(homedir()),
      pickApp,
      // The same folder as the one of the old update script and of `core/paths.lua`.
      prefsDir: join(homedir(), '.local', 'state', '纸墨', '偏好'),
      sync: { git: folder => createGit(folder), clock: systemClock, off: switchedOff(process.env) },
    },
    menu: {
      home: homedir(),
      open: args => void runProgram('/usr/bin/open', args),
    },
    placement: {
      path: join(support, 'placement.json'),
      writeText: writePrivate,
    },
    spots: {
      path: join(support, 'places.json'),
      writeText: writePrivate,
    },
    usage: { dir: support },
    summon: {
      read: () => readFile(join(support, 'raycast-greet.json'), 'utf8'),
      write: text => writePrivate(join(support, 'raycast-greet.json'), text),
    },
    // A click on a notification about reminders opens the application of them.
    notify: (notice) => {
      if (!electron.Notification?.isSupported())
        return
      const notification = new electron.Notification({ title: notice.title, body: notice.body })
      if (notice.reminders)
        notification.on('click', () => void electron.shell.openPath('/System/Applications/Reminders.app'))
      notification.show()
    },
    // Only the number of idle seconds, and whether the screen is locked.
    readIdle: () => ({ seconds: powerMonitor.getSystemIdleTime(), locked: powerMonitor.getSystemIdleState(1) === 'locked' }),
    onSystemEvent: (callback) => {
      const wake = (): void => callback('wake')
      const unlock = (): void => callback('unlock')
      const screens = (): void => callback('screens')
      powerMonitor.on('resume', wake)
      powerMonitor.on('unlock-screen', unlock)
      screen.on('display-added', screens)
      screen.on('display-removed', screens)
      screen.on('display-metrics-changed', screens)
      return () => {
        powerMonitor.removeListener('resume', wake)
        powerMonitor.removeListener('unlock-screen', unlock)
        screen.removeListener('display-added', screens)
        screen.removeListener('display-removed', screens)
        screen.removeListener('display-metrics-changed', screens)
      }
    },
    chatReading: {
      // `net.fetch` goes through the proxy of the system, as her voice does.
      fetch: (url, init) => electron.net.fetch(url, init),
      readKey: async () => {
        const out = await runProgram('/usr/bin/security', ['find-generic-password', '-s', KEY_SERVICES.deepseek, '-a', 'hammerspoon', '-w'])
        return out.code === 0 ? out.stdout.trim() || undefined : undefined
      },
      officialVoice: readOfficialVoice,
    },
    channel: {
      readConfigText: () => readFile(join(app.getPath('userData'), 'server-channel-config.json'), 'utf8'),
      createSocket: url => new WebSocket(url) as unknown as SocketLike,
      port: channelPort(),
    },
  }

  return deps
}

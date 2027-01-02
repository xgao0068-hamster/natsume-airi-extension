import process from 'node:process'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createElectronDeps, parseMediaSourceId } from './electron-adapter'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

type Electron = Parameters<typeof createElectronDeps>[0]

describe('the number of a window from its media source', () => {
  it('reads the number of the window server', () => {
    expect(parseMediaSourceId('window:4021:0')).toBe(4021)
    expect(parseMediaSourceId('window:7:12')).toBe(7)
  })

  it('takes anything else for no number', () => {
    for (const text of ['', 'screen:1:0', 'window:0:0', 'window:abc:0', 'window:12', 'window:12:0:1', 'window:99999999999:0', 'xwindow:5:0'])
      expect(parseMediaSourceId(text), text).toBeUndefined()
  })
})

describe('the switch of the settings sync', () => {
  it('reaches the settings from the environment of the app', () => {
    const off = () => createElectronDeps({} as unknown as Electron, { extensionDir: '/home/user/extension' }).settings?.sync?.off
    vi.stubEnv('NATSUME_NO_SETTINGS_SYNC', '')
    expect(off()).toBe(false)
    vi.stubEnv('NATSUME_NO_SETTINGS_SYNC', '1')
    expect(off()).toBe(true)
  })
})

describe('ending the body process', () => {
  // `kill` of an Electron utility process waits on the calling thread until the child has exited, so a child that
  // is stopped kept the main process of the official app still for 2 seconds.
  it('signals the child by its own process id, and does not call the kill of Electron', () => {
    const signal = vi.spyOn(process, 'kill').mockImplementation(() => true)
    const electronKill = vi.fn(() => true)
    const child = { pid: 4321, postMessage: vi.fn(), on: vi.fn(), kill: electronKill }
    const electron = { utilityProcess: { fork: () => child } } as unknown as Electron
    const deps = createElectronDeps(electron, { extensionDir: '/home/user/extension' })
    deps.spawnBody?.({ onMessage: vi.fn(), onExit: vi.fn() }).kill()
    expect(signal.mock.calls).toEqual([[4321, 'SIGKILL']])
    expect(electronKill).not.toHaveBeenCalled()
  })
})

describe('ending the watch process', () => {
  it('requests shutdown first and only forces a stuck watcher', () => {
    vi.useFakeTimers()
    try {
      const signal = vi.spyOn(process, 'kill').mockImplementation(() => true)
      for (const stuck of [false, true]) {
        signal.mockClear()
        const child = { pid: 4321, postMessage: vi.fn(), on: vi.fn(), once: vi.fn() }
        const electron = { utilityProcess: { fork: () => child } } as unknown as Electron
        const deps = createElectronDeps(electron, { extensionDir: '/home/user/extension' })
        const watch = deps.desk!.spawn({ onMessage: vi.fn(), onExit: vi.fn() })
        watch.stop!()
        expect(signal.mock.calls).toEqual([[4321, 'SIGTERM']])
        if (!stuck)
          child.once.mock.calls.find(([event]) => event === 'exit')![1]()
        vi.advanceTimersByTime(7000)
        expect(signal).toHaveBeenCalledTimes(stuck ? 2 : 1)
        if (stuck)
          expect(signal).toHaveBeenLastCalledWith(4321, 'SIGKILL')
      }
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('closing the stage window', () => {
  // `close()` of Electron asks the page first. A page whose renderer is gone does not answer, and the window stays
  // on the screen where she was.
  it('takes a window whose page does not answer off the screen, and destroys it', () => {
    let destroyed = false
    let visible = true
    const window = {
      id: 1,
      webContents: { setWindowOpenHandler: vi.fn(), on: vi.fn(), send: vi.fn() },
      setAlwaysOnTop: vi.fn(),
      setIgnoreMouseEvents: vi.fn(),
      once: vi.fn(),
      loadFile: async () => {},
      isDestroyed: () => destroyed,
      close: vi.fn(),
      hide: () => {
        visible = false
      },
      destroy: () => {
        destroyed = true
      },
    }
    const electron = {
      BrowserWindow: function BrowserWindow() {
        return window
      },
      session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }) },
    } as unknown as Electron
    const port = createElectronDeps(electron, { extensionDir: '/home/user/extension' }).createStageWindow({ x: 0, y: 0, width: 270, height: 390 })
    port.close()
    expect({ visible, destroyed }).toEqual({ visible: false, destroyed: true })
    expect(() => port.close()).not.toThrow()
  })
})

describe('opening the official floating chat', () => {
  function setup(raiseWorks = true) {
    const page = 'file:///home/user/airi/out/bundle/renderer/index.html'
    let shown = true
    const floating = {
      id: 2,
      webContents: {
        getURL: () => page + '#/chat-floating?stage-runtime=minimal',
        executeJavaScript: vi.fn(async () => undefined),
      },
      isDestroyed: () => false,
      isVisible: () => shown,
      isFocused: () => shown,
      isMinimized: () => false,
      getParentWindow: () => null,
      show: vi.fn(() => { shown = raiseWorks }),
      focus: vi.fn(),
      moveTop: vi.fn(),
    }
    const legacy = {
      ...floating,
      id: 3,
      webContents: { getURL: () => page + '#/chat' },
      isVisible: () => true,
      isFocused: () => true,
    }
    const leader = {
      id: 1,
      isDestroyed: () => false,
      webContents: {
        getURL: () => page + '?synced-leader=true#/',
        executeJavaScript: async () => {
          // AIRI's hideWithMain runs after the macOS parent window finishes hiding.
          setTimeout(() => { shown = false }, 300)
          return 'floating'
        },
      },
    }
    const electron = {
      app: { getAppPath: () => '/home/user/airi', focus: vi.fn() },
      BrowserWindow: {
        getAllWindows: () => [leader, legacy, floating],
        fromId: (id: number) => id === floating.id ? floating : legacy,
      },
    } as unknown as Electron
    const deps = createElectronDeps(electron, { extensionDir: '/home/user/extension' })
    return { open: deps.openOfficialChat!, floating }
  }

  it('raises the floating window again after the delayed parent hide, even with a focused legacy window', async () => {
    const { open, floating } = setup()
    expect(await open(() => true, vi.fn())).toBe(true)
    expect(floating.show).toHaveBeenCalledOnce()
    expect(floating.isFocused()).toBe(true)
    expect(floating.webContents.executeJavaScript).toHaveBeenCalledOnce()
  })

  it('reports failure when the selected floating window stays hidden after the retry', async () => {
    const { open, floating } = setup(false)
    expect(await open(() => true, vi.fn())).toBe(false)
    expect(floating.show).toHaveBeenCalledOnce()
    expect(floating.webContents.executeJavaScript).not.toHaveBeenCalled()
  })
})

describe('the session guard of the official main window', () => {
  const page = 'file:///home/user/airi/out/bundle/renderer/index.html'

  function officialWindow(id: number, url: string) {
    const loads = new Set<() => void>()
    return {
      id,
      loads,
      isDestroyed: () => false,
      once: vi.fn(),
      webContents: {
        getURL: () => url,
        executeJavaScript: vi.fn(async (_code: string) => 'installed'),
        on: (_event: string, listener: () => void) => loads.add(listener),
        removeListener: (_event: string, listener: () => void) => loads.delete(listener),
      },
    }
  }

  it('goes into the main page only, again after a reload, and is removed at the stop', async () => {
    const main = officialWindow(1, `${page}?synced-leader=true#/`)
    const others = [officialWindow(2, `${page}#/inlay`), officialWindow(3, `${page}?synced-leader=true#/settings`)]
    const electron = {
      app: { getAppPath: () => '/home/user/airi', on: vi.fn(), removeListener: vi.fn() },
      BrowserWindow: { getAllWindows: () => [main, ...others] },
    } as unknown as Electron
    const report = vi.fn()
    const stop = createElectronDeps(electron, { extensionDir: '/home/user/extension' }).guardOfficialSession!(report)
    main.loads.forEach(load => load())
    await vi.waitFor(() => expect(report.mock.calls).toEqual([['installed'], ['installed']]))
    for (const window of others)
      expect(window.webContents.executeJavaScript).not.toHaveBeenCalled()
    stop()
    expect(main.webContents.executeJavaScript).toHaveBeenCalledTimes(3)
    expect(main.webContents.executeJavaScript.mock.calls[2]![0]).toContain('__natsumeSessionGuard?.stop()')
    expect(main.loads.size).toBe(0)
  })
})

describe('the test of a key of the settings', () => {
  it('asks with the network of Electron, which goes through the proxy of the system', async () => {
    const fetch = vi.fn(async (_url: string, _init: unknown) => ({ status: 401 }))
    const global = vi.spyOn(globalThis, 'fetch')
    const electron = { net: { fetch } } as unknown as Electron
    const get = createElectronDeps(electron, { extensionDir: '/home/user/extension' }).settings!.get
    expect(await get('https://example.com/check', { authorization: 'Bearer example' })).toBe(401)
    expect(fetch.mock.calls[0]![0]).toBe('https://example.com/check')
    expect(global).not.toHaveBeenCalled()
    global.mockRestore()
  })
})

describe('the state of the official chat, as the adapter reads it', () => {
  const page = 'file:///home/user/airi/out/bundle/renderer/index.html'

  function read(run: (code: string) => Promise<unknown>, url = `${page}?synced-leader=true#/`) {
    const window = { id: 1, isDestroyed: () => false, webContents: { getURL: () => url, executeJavaScript: vi.fn(run) } }
    const electron = {
      app: { getAppPath: () => '/home/user/airi' },
      BrowserWindow: { getAllWindows: () => [window] },
    } as unknown as Electron
    return createElectronDeps(electron, { extensionDir: '/home/user/extension' }).readOfficialChatState!()
  }

  it('gives a word of the list from the main page', async () => {
    expect(await read(async () => 'no-model')).toBe('no-model')
  })

  it('lets nothing else out of the page', async () => {
    expect(await read(async () => 'session-1234')).toBe('unknown')
    expect(await read(async () => ({ state: 'idle' }))).toBe('unknown')
    expect(await read(async () => {
      throw new Error('private text')
    })).toBe('unknown')
  })

  it('is unknown without the main page', async () => {
    expect(await read(async () => 'idle', `${page}#/chat`)).toBe('unknown')
  })
})

describe('the size and the frames of an official window', () => {
  function official(run: (code: string) => Promise<unknown>) {
    const window = {
      id: 1,
      isDestroyed: () => false,
      getBounds: () => ({ x: 1, y: 2, width: 450, height: 600 }),
      setBounds: vi.fn(),
      webContents: { executeJavaScript: vi.fn(run) },
    }
    const electron = { BrowserWindow: { getAllWindows: () => [window] } } as unknown as Electron
    const [wrapped] = createElectronDeps(electron, { extensionDir: '/home/user/extension' }).listOfficialWindows()
    return { window, wrapped: wrapped! }
  }

  it('passes the bounds through', () => {
    const { window, wrapped } = official(async () => 0)
    expect(wrapped.getBounds!()).toEqual({ x: 1, y: 2, width: 450, height: 600 })
    wrapped.setBounds!({ x: 1, y: 2, width: 451, height: 600 })
    expect(window.setBounds.mock.calls).toEqual([[{ x: 1, y: 2, width: 451, height: 600 }]])
  })

  it('lets only a number out of the page', async () => {
    expect(await official(async () => 30).wrapped.countFrames!()).toBe(30)
    expect(await official(async () => 'private text').wrapped.countFrames!()).toBeUndefined()
    expect(await official(async () => {
      throw new Error('private text')
    }).wrapped.countFrames!()).toBeUndefined()
  })

  it('gives up on a page that does not answer', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const result = official(() => new Promise(() => {})).wrapped.countFrames!()
      await vi.advanceTimersByTimeAsync(5000)
      expect(await result).toBeUndefined()
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('the names of her background processes (PRO-1470)', () => {
  it('passes on her own processes only', () => {
    const electron = {
      app: { getAppMetrics: () => [{ pid: 5, name: 'natsume-body' }, { pid: 6, name: 'Network Service' }, { pid: 7 }] },
    } as unknown as Electron
    const deps = createElectronDeps(electron, { extensionDir: '/home/user/extension' })
    expect(deps.backgroundProcesses?.()).toEqual([{ pid: 5, name: 'natsume-body' }])
  })
})

it('delivers beat text separately from page loads and stops at window destruction', () => {
  let destroyed = false
  const executeJavaScript = vi.fn(async (_code: string) => {})
  const electron = {
    BrowserWindow: class {
      id = 1
      webContents = { setWindowOpenHandler: vi.fn(), on: vi.fn(), executeJavaScript }
      once = vi.fn()
      on = vi.fn()
      loadFile = async () => {}
      isDestroyed = () => destroyed
    },
    ipcMain: { on: vi.fn() },
    session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }) },
  } as unknown as Electron
  const port = createElectronDeps(electron, { extensionDir: '/home/user/extension' }).settings!.createWindow({ message: vi.fn(), closed: vi.fn() })
  port.beatStatus('已跟拍')
  port.beatStatus('等待音乐')
  destroyed = true
  port.beatStatus('已关闭')
  expect(executeJavaScript.mock.calls).toEqual([
    ['window.settings && window.settings.beatStatus("已跟拍", 1)'],
    ['window.settings && window.settings.beatStatus("等待音乐", 2)'],
  ])
})

it('closes the settings window when its page is gone, so that a loop of the preview can stop (PRO-1633)', () => {
  const heard = new Map<string, () => void>()
  const destroy = vi.fn()
  const electron = {
    BrowserWindow: class {
      id = 1
      webContents = { setWindowOpenHandler: vi.fn(), on: (name: string, callback: () => void) => heard.set(name, callback), executeJavaScript: vi.fn() }
      once = vi.fn()
      on = vi.fn()
      loadFile = async () => {}
      isDestroyed = () => false
      destroy = destroy
    },
    ipcMain: { on: vi.fn() },
    session: { fromPartition: () => ({ setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() }) },
  } as unknown as Electron
  createElectronDeps(electron, { extensionDir: '/home/user/extension' }).settings!.createWindow({ message: vi.fn(), closed: vi.fn() })
  expect(destroy).not.toHaveBeenCalled()
  heard.get('render-process-gone')!()
  expect(destroy).toHaveBeenCalledTimes(1)
})

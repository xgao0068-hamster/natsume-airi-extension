import process from 'node:process'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createElectronDeps, parseMediaSourceId } from './electron-adapter'

afterEach(() => vi.restoreAllMocks())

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

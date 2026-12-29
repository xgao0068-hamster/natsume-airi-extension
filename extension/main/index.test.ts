import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import extension from './index'
import { startMainLayer } from './extension-setup'
import { MemoryLogger } from './test-support'

// These tests never load the real `electron` package: in a plain Node process, importing it
// can start a download of the binary. The loader is a function that the test gives.

const cleanups: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('natsume.main-layer')]
})

async function emptyDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'natsume-entry-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  return dir
}

/** The little of Electron that the start touches before the layer finds nothing to do. */
const fakeElectron = () => ({
  app: { getPath: () => '/home/user/data', once: () => {} },
}) as never

describe('the entry', () => {
  it.each(['dispose', 'quit'])('persists the final event on %s', async (action) => {
    const logHome = await emptyDir()
    const added: Array<{ dispose: () => Promise<void> }> = []
    const app = Object.assign(new EventEmitter(), { getPath: () => logHome, quit: vi.fn() })
    await startMainLayer({
      context: { subscriptions: { add: (item: typeof added[number]) => added.push(item) } },
      loadElectron: async () => ({ app }) as never,
      extensionDir: logHome,
      logHome,
      logger: new MemoryLogger(),
    })
    if (action === 'quit') {
      const preventDefault = vi.fn()
      app.emit('before-quit')
      app.emit('will-quit', { preventDefault })
      expect(preventDefault).toHaveBeenCalledOnce()
      await vi.waitFor(() => expect(app.quit).toHaveBeenCalledOnce())
    }
    else {
      await added[0]!.dispose()
      expect(app.listenerCount('will-quit')).toBe(0)
    }
    const data = await readFile(join(logHome, 'Library', 'Logs', 'zhimo-natsume', 'extension.log'), 'utf8')
    expect(data).toContain('[main] extension-start')
    expect(data).toMatch(/\[main\] extension-stop\n$/)
  })

  it('has the shape that the host checks', () => {
    expect(extension.id).toBe('natsume')
    expect(typeof extension.setup).toBe('function')
  })

  it('does not throw when Electron cannot be loaded, and says so in the log', async () => {
    const logger = new MemoryLogger()
    await expect(startMainLayer({
      context: {},
      loadElectron: async () => {
        throw new Error('no electron here')
      },
      extensionDir: await emptyDir(),
      logger,
    })).resolves.toBeUndefined()
    expect(logger.lines).toEqual(['[natsume] setup-failed error=Error'])
  })

  it('stops with one log line when the module is not the one of Electron', async () => {
    const logger = new MemoryLogger()
    await startMainLayer({ context: {}, loadElectron: async () => ({}) as never, extensionDir: await emptyDir(), logger })
    expect(logger.lines).toEqual(['[natsume] not-in-electron'])
  })

  it('gives the host a cleanup in `subscriptions` before it loads Electron', async () => {
    const added: Array<{ dispose: () => unknown }> = []
    const context = { subscriptions: { add: (item: { dispose: () => unknown }) => added.push(item) } }
    const logger = new MemoryLogger()
    let loaded = false
    await startMainLayer({
      context,
      loadElectron: async () => {
        loaded = added.length === 1
        return fakeElectron()
      },
      extensionDir: await emptyDir(),
      logger,
    })
    expect(loaded).toBe(true)
    await added[0]?.dispose()
    await added[0]?.dispose()
    expect(logger.text).not.toContain('setup-failed')
  })

  it('does not start the layer when the host stopped the extension while Electron was loading', async () => {
    const added: Array<{ dispose: () => unknown }> = []
    const context = { subscriptions: { add: (item: { dispose: () => unknown }) => added.push(item) } }
    const logger = new MemoryLogger()
    await startMainLayer({
      context,
      loadElectron: async () => {
        await added[0]?.dispose()
        return fakeElectron()
      },
      extensionDir: await emptyDir(),
      logger,
    })
    expect(logger.text).not.toContain('body-owner')
    expect((globalThis as Record<symbol, unknown>)[Symbol.for('natsume.main-layer')]).toBeUndefined()
  })

  it('works with a context that has no subscriptions', async () => {
    const logger = new MemoryLogger()
    for (const context of [undefined, null, {}, { subscriptions: {} }, { subscriptions: { add: 1 } }])
      await startMainLayer({ context, loadElectron: async () => ({}) as never, extensionDir: await emptyDir(), logger })
    expect(logger.lines.every(line => line === '[natsume] not-in-electron')).toBe(true)
  })

  it('stops the layer of an earlier start when it starts again', async () => {
    const logger = new MemoryLogger()
    const first = { subscriptions: { add: () => {} } }
    await startMainLayer({ context: first, loadElectron: async () => fakeElectron(), extensionDir: await emptyDir(), logger })
    const firstLayer = (globalThis as Record<symbol, { isStarted: boolean } | undefined>)[Symbol.for('natsume.main-layer')]
    expect(firstLayer).toBeDefined()
    await startMainLayer({ context: first, loadElectron: async () => fakeElectron(), extensionDir: await emptyDir(), logger })
    const secondLayer = (globalThis as Record<symbol, unknown>)[Symbol.for('natsume.main-layer')]
    expect(secondLayer).toBeDefined()
    expect(secondLayer).not.toBe(firstLayer)
  })
})

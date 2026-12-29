import type * as ElectronModule from 'electron'

import type { Logger } from './ports'
import { createElectronDeps } from './electron-adapter'
import { logLine, errorName, systemClock } from './ports'
import { localLog } from './local-log'
import { LayerHost } from './revive'

type Electron = typeof ElectronModule

export interface SetupOptions {
  /** The `ctx` that the host gives to `setup`. Only `subscriptions.add` is used, and only when it is there. */
  context: unknown
  /** Loads the `electron` module. The entry file gives a dynamic import. A test gives its own. */
  loadElectron: () => Promise<Electron>
  /** The folder of the built entry file. */
  extensionDir: string
  logger: Logger
  logHome?: string
}

/**
 * The running layer is kept under a key on `globalThis`. The host may import the entry file
 * again when it reloads the extension, and a new module copy would not see a variable of the
 * old copy.
 */
const REGISTRY_KEY = Symbol.for('natsume.main-layer')

interface Registry {
  /** A `LayerHost`, or the layer itself of an older copy. Both can be disposed. */
  [REGISTRY_KEY]?: Disposable
}

interface Disposable {
  dispose: () => void | Promise<void>
}

/** Finds `ctx.subscriptions.add` of the host, which runs the cleanup when the extension is stopped or reloaded. */
function subscriptionsOf(context: unknown): { add: (disposable: Disposable) => unknown } | undefined {
  if (typeof context !== 'object' || context === null || !('subscriptions' in context))
    return undefined
  const subscriptions = context.subscriptions
  if (typeof subscriptions !== 'object' || subscriptions === null || !('add' in subscriptions) || typeof subscriptions.add !== 'function')
    return undefined
  return subscriptions as { add: (disposable: Disposable) => unknown }
}

/**
 * Starts the main layer. It never throws: a failure here must not reach the host.
 *
 * The cleanup is registered at once, before the layer exists, so a stop that comes while the
 * layer is still starting is not lost.
 */
export async function startMainLayer(options: SetupOptions): Promise<void> {
  const log = options.logHome ? localLog(options.logHome, options.logger) : undefined
  const logger = log?.logger ?? options.logger
  let host: LayerHost | undefined
  let stopped = false
  let removeQuitHook: (() => void) | undefined
  const cleanup = {
    dispose: async () => {
      if (!stopped)
        log?.save(logLine('extension-stop'))
      stopped = true
      try {
        await host?.dispose()
      }
      finally {
        await log?.flush()
        removeQuitHook?.()
      }
    },
  }
  try {
    subscriptionsOf(options.context)?.add(cleanup)

    const electron = await options.loadElectron()
    if (!electron?.app || typeof electron.app.getPath !== 'function') {
      logger.warn(logLine('not-in-electron'))
      return
    }
    const registry = globalThis as Registry
    await registry[REGISTRY_KEY]?.dispose()
    if (stopped)
      return

    if (log) {
      log.save(logLine('extension-start'))
      // Start writing while Electron closes its windows. It does not await listeners.
      const stopping = () => log.save(logLine('extension-stop'))
      const quit = (event: ElectronModule.Event) => {
        if (event.defaultPrevented)
          return
        // A normal drain has already finished. Never hold up quit indefinitely.
        if (log.busy()) {
          event.preventDefault()
          void log.flush().then(() => electron.app.quit())
        }
      }
      electron.app.once('before-quit', stopping)
      electron.app.once('will-quit', quit)
      removeQuitHook = () => {
        electron.app.removeListener('before-quit', stopping)
        electron.app.removeListener('will-quit', quit)
      }
    }
    const deps = createElectronDeps(electron, { extensionDir: options.extensionDir })
    host = new LayerHost({ ...deps, clock: systemClock, logger })
    registry[REGISTRY_KEY] = cleanup
    await host.start()
    if (stopped)
      await host.dispose()
  }
  catch (error) {
    logger.warn(logLine('setup-failed', { error: errorName(error) }))
  }
}

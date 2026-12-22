import type * as ElectronModule from 'electron'

import type { Logger } from './ports'
import { createElectronDeps } from './electron-adapter'
import { MainLayer } from './main-layer'
import { logLine, errorName, systemClock } from './ports'

type Electron = typeof ElectronModule

export interface SetupOptions {
  /** The `ctx` that the host gives to `setup`. Only `subscriptions.add` is used, and only when it is there. */
  context: unknown
  /** Loads the `electron` module. The entry file gives a dynamic import. A test gives its own. */
  loadElectron: () => Promise<Electron>
  /** The folder of the built entry file. */
  extensionDir: string
  logger: Logger
}

/**
 * The running layer is kept under a key on `globalThis`. The host may import the entry file
 * again when it reloads the extension, and a new module copy would not see a variable of the
 * old copy.
 */
const REGISTRY_KEY = Symbol.for('natsume.main-layer')

interface Registry {
  [REGISTRY_KEY]?: MainLayer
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
  const { logger } = options
  let layer: MainLayer | undefined
  let stopped = false
  try {
    subscriptionsOf(options.context)?.add({
      dispose: async () => {
        stopped = true
        await layer?.dispose()
      },
    })

    const electron = await options.loadElectron()
    if (!electron?.app || typeof electron.app.getPath !== 'function') {
      logger.warn(logLine('not-in-electron'))
      return
    }
    const registry = globalThis as Registry
    await registry[REGISTRY_KEY]?.dispose()
    if (stopped)
      return

    const { deps, onQuit } = createElectronDeps(electron, { extensionDir: options.extensionDir })
    layer = new MainLayer({ ...deps, clock: systemClock, logger })
    registry[REGISTRY_KEY] = layer
    // The app may quit without a stop call for the extension. The official window must come back.
    const started = layer
    onQuit(() => {
      void started.dispose()
    })
    await layer.start()
    if (stopped)
      await layer.dispose()
  }
  catch (error) {
    logger.warn(logLine('setup-failed', { error: errorName(error) }))
  }
}

import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { EXTENSION_ID } from '../shared/identity'
import { createElectronDeps } from './electron-adapter'
import { MainLayer } from './main-layer'
import { systemClock } from './ports'
import type { Logger } from './ports'

/**
 * The shape the AIRI host accepts from an entrypoint: a default export with
 * an `id` string and a `setup` function. The host loads the file with a
 * dynamic `import()` and checks only these two members.
 *
 * The official SDK package is private and is not published, and `defineExtension`
 * there returns its argument unchanged. So this file declares the shape itself
 * and has no runtime import of the SDK.
 */
interface ExtensionDefinition {
  id: string
  setup: (context: unknown) => Promise<void> | void
}

const logger: Logger = {
  info: line => console.info(line),
  warn: line => console.warn(line),
}

/** The running main layer. A second `setup` stops the first one. */
let current: MainLayer | undefined

/**
 * Starts the main layer. It never throws: a failure here must not reach the host.
 * It does not wait for the layer to finish starting, so `setup` returns at once.
 */
async function startMainLayer(): Promise<void> {
  try {
    // A dynamic import: a plain Node process, such as a test, can load this file without Electron.
    const electron = await import('electron')
    if (!electron.app || typeof electron.app.getPath !== 'function') {
      logger.warn('[natsume] not-in-electron')
      return
    }
    await current?.dispose()
    const { deps, onQuit } = createElectronDeps(electron, { extensionDir: dirname(fileURLToPath(import.meta.url)) })
    const layer = new MainLayer({ ...deps, clock: systemClock, logger })
    current = layer
    // The host may quit without a stop call for the extension. The official window must come back.
    onQuit(() => {
      void layer.dispose()
    })
    await layer.start()
  }
  catch (error) {
    logger.warn(`[natsume] setup-failed error=${error instanceof Error ? error.name : typeof error}`)
  }
}

const extension: ExtensionDefinition = {
  id: EXTENSION_ID,
  setup() {
    void startMainLayer()
  },
}

export default extension

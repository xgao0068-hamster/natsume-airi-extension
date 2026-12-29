import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { EXTENSION_ID } from '../shared/identity'
import { startMainLayer } from './extension-setup'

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

const extension: ExtensionDefinition = {
  id: EXTENSION_ID,
  setup(context) {
    // `setup` returns at once. The layer starts in the background, and does not throw into the host.
    void startMainLayer({
      context,
      logHome: homedir(),
      // A dynamic import: a plain Node process can load this file without Electron.
      loadElectron: () => import('electron'),
      extensionDir: dirname(fileURLToPath(import.meta.url)),
      logger: { info: line => console.info(line), warn: line => console.warn(line) },
    })
  },
}

export default extension

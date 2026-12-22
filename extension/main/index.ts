import { EXTENSION_ID } from '../shared/identity'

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
  setup() {
    // The skeleton has nothing to start yet. The main layer comes in a later change.
    console.info(`[${EXTENSION_ID}] extension loaded`)
  },
}

export default extension

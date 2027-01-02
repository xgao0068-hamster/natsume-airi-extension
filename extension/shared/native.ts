/**
 * Where the native programs of the extension are. In an installed version (`natsume/<version>/`) they are in
 * `natsume/native/`, so their path does not change from one version to the next, and macOS does not ask for their
 * permissions again. A version puts its own programs there when it starts (`main/native.ts`). In a build folder
 * they are beside the script.
 */
import { basename, dirname, join } from 'node:path'

import { EXTENSION_ID } from './identity'

export function nativeFolder(scriptFolder: string): string {
  const parent = dirname(scriptFolder)
  return basename(parent) === EXTENSION_ID ? join(parent, 'native') : scriptFolder
}

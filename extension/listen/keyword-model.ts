/**
 * Whether the files of the keyword model are the pinned ones (`natsume-listen/models.lua`). A file that did
 * not change is not read again. A file that was written in the last second is: the time of a file is not
 * exact enough to tell two writes apart then.
 */
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import pins from '../../hammerspoon/plugins/natsume-listen/voice-models.json'

export interface ModelPins {
  directory: string
  files: Record<string, { name: string, size: number, sha256: string }>
}

/** The folder of the model below `root`, when every file is there and right. */
export function createKeywordModel(root: string, model: ModelPins = pins.kws): () => string | undefined {
  const verified = new Map<string, string>()

  function right(path: string, size: number, sha256: string): boolean {
    try {
      const found = statSync(path)
      if (!found.isFile() || found.size !== size)
        return false
      const stamp = `${found.ino}:${found.size}:${found.mtimeMs}:${found.ctimeMs}`
      if (verified.get(path) === stamp)
        return true
      if (createHash('sha256').update(readFileSync(path)).digest('hex') !== sha256)
        return false
      if (Date.now() > Math.max(found.mtimeMs, found.ctimeMs) + 1000)
        verified.set(path, stamp)
      return true
    }
    catch {
      return false
    }
  }

  return () => {
    const directory = join(root, model.directory)
    return Object.values(model.files).every(file => right(join(directory, file.name), file.size, file.sha256))
      ? directory
      : undefined
  }
}

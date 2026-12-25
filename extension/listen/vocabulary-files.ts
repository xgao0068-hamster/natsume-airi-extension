/** The files of the vocabulary on disk (`core/atomicfile.lua`). */
import type { VocabularyFiles } from './vocabulary'

import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'

export const diskFiles: VocabularyFiles = {
  read(path) {
    try {
      return readFileSync(path, 'utf8')
    }
    catch {
      return undefined
    }
  },
  write(path, text) {
    const temporary = `${path}.tmp-${randomUUID()}`
    try {
      writeFileSync(temporary, text)
      renameSync(temporary, path)
    }
    catch (error) {
      rmSync(temporary, { force: true })
      throw error
    }
  },
}

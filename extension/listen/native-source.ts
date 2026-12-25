/** The text of a Swift source, for the specs that hold it to a rule. The programs run on a Mac only. */
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export function nativeSource(name: string): string {
  return readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'native', name), 'utf8')
}

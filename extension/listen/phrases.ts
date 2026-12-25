/**
 * The words of the commands: `natsume-listen/command-phrases.json`. The code only reads the file. A file
 * that cannot be read keeps the last good one.
 */
import { isRecord, stringsOf } from './text'

export class Phrases {
  private data: Record<string, unknown> = {}
  private readonly log: (event: string) => void

  constructor(log: (event: string) => void = () => {}) {
    this.log = log
  }

  load(text: string | undefined): boolean {
    if (text === undefined)
      return false
    let value: unknown
    try {
      value = JSON.parse(text)
    }
    catch {
      value = undefined
    }
    if (!isRecord(value)) {
      this.log('phrases.invalid')
      return false
    }
    this.data = value
    return true
  }

  /** A section that is a list of words. */
  list(key: string): string[] {
    return stringsOf(this.data[key])
  }

  /** A section with named parts. */
  section(key: string): Record<string, unknown> {
    const value = this.data[key]
    return isRecord(value) ? value : {}
  }

  /** A section that is a list of pairs: the phrase and the command. */
  pairs(key: string): [string, string][] {
    const value = this.data[key]
    if (!Array.isArray(value))
      return []
    return value.flatMap((item) => {
      const [phrase, command] = stringsOf(item)
      return phrase !== undefined && command !== undefined ? [[phrase, command]] : []
    })
  }
}

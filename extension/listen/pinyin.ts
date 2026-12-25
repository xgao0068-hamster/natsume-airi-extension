/**
 * Comparison by sound (`core/pinyin.lua`). The table from a Chinese character to its pinyin without tones
 * is given from outside: macOS builds it, and the tests give a small one. Without a table, a Chinese
 * character has no sound.
 */
import { lowerAscii } from './text'

export type PinyinTable = Readonly<Record<string, string>>

export interface Span {
  /** The sound of one character: its pinyin, or the letter or digit itself, or nothing. */
  sound: string
  /** The index in the text after this character. */
  end: number
  /** It is not ASCII. */
  wide: boolean
}

export class Pinyin {
  private table: PinyinTable | undefined

  constructor(table?: PinyinTable) {
    this.table = table
  }

  setTable(table: PinyinTable): void {
    this.table = table
  }

  get ready(): boolean {
    return this.table !== undefined
  }

  private soundOf(char: string): string {
    if (char.charCodeAt(0) < 128)
      return /[0-9A-Za-z]/.test(char) ? lowerAscii(char) : ''
    return this.table?.[char] ?? ''
  }

  romanize(text: string): string {
    return Array.from(text, char => this.soundOf(char)).join('')
  }

  spans(text: string): Span[] {
    let end = 0
    return Array.from(text, (char) => {
      end += char.length
      return { sound: this.soundOf(char), end, wide: char.charCodeAt(0) >= 128 }
    })
  }

  /** Near means: at most "length of the sound of `target` times `ratio`" steps apart. */
  near(heard: string, target: string, ratio: number): { near: boolean, distance: number } {
    const a = this.romanize(heard)
    const b = this.romanize(target)
    if (a === '' || b === '')
      return { near: false, distance: Number.POSITIVE_INFINITY }
    const steps = distance(a, b)
    return { near: steps <= Math.floor(b.length * ratio + 0.5), distance: steps }
  }
}

/** The edit distance. Two neighbors that changed places are one step. Both sides are ASCII. */
export function distance(a: string, b: string): number {
  if (a.length === 0)
    return b.length
  if (b.length === 0)
    return a.length
  let before: number[] = []
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let best = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        best = Math.min(best, before[j - 2]! + 1)
      row.push(best)
    }
    before = previous
    previous = row
  }
  return previous[b.length]!
}

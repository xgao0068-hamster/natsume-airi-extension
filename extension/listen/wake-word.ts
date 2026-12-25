/** Whether a sentence starts with a wake word (`wakeroute.lua`, `wakeSplit`). */
import type { Phrases } from './phrases'
import type { Pinyin } from './pinyin'
import type { Vocabulary } from './vocabulary'

import { distance } from './pinyin'
import { byteLength, lowerAscii, trimAll } from './text'

export interface WakeSplit {
  word: string
  rest: string
}

/** `fuzzy` is for the way after the keyword model heard the word: the head may only sound like it. */
export type SplitWakeWord = (text: string, words?: readonly string[], fuzzy?: boolean) => WakeSplit | undefined

export interface WakeSplitDeps {
  vocabulary: Vocabulary
  phrases: Phrases
  pinyin: Pinyin
  /** `listen.wakeFuzz`. */
  fuzz: () => number
}

export function createWakeSplit({ vocabulary, phrases, pinyin, fuzz }: WakeSplitDeps): SplitWakeWord {
  /**
   * The head is cut only between characters: as many Chinese characters as the wake word has, or whole
   * English words. A Chinese wake word is also compared with English spellings.
   */
  function bySound(text: string, words: readonly string[]): WakeSplit | undefined {
    if (!pinyin.ready)
      return undefined
    const spans = pinyin.spans(text)
    let best: { steps: number, end: number } | undefined
    for (const word of words) {
      const target = pinyin.romanize(word)
      const wanted = pinyin.spans(word).filter(span => span.wide).length
      if (target.length < 3)
        continue
      const allowed = Math.floor(target.length * fuzz() + 0.5)
      let heard = ''
      let chinese = 0
      for (const [index, span] of spans.entries()) {
        heard += span.sound
        if (span.wide)
          chinese++
        if (heard.length > target.length + allowed)
          break
        const next = spans[index + 1]
        const wordEnd = !span.wide && !(next !== undefined && !next.wide && next.sound !== '')
        const edge = span.sound !== '' && ((wanted > 0 && span.wide && chinese === wanted) || (chinese === 0 && wordEnd))
        if (!edge)
          continue
        const steps = distance(heard, target)
        if (steps <= allowed && (best === undefined || steps < best.steps))
          best = { steps, end: span.end }
      }
    }
    return best && { word: text.slice(0, best.end), rest: trimAll(text.slice(best.end)) }
  }

  return (text, words = vocabulary.wakeWords(), fuzzy = false) => {
    const spellings = words.flatMap(word => [word, ...vocabulary.wakeSpellings(word)])
    // The longest first, so that a longer name is not cut after a shorter one.
    spellings.sort((a, b) => byteLength(b) - byteLength(a))

    function at(head: string): WakeSplit | undefined {
      const lowered = lowerAscii(head)
      for (const word of spellings) {
        if (!lowered.startsWith(lowerAscii(word)))
          continue
        const rest = head.slice(word.length)
        // An English wake word with a letter right after it is another word.
        if (/[A-Za-z]$/.test(word) && /^[A-Za-z]/.test(rest))
          continue
        return { word, rest: trimAll(rest) }
      }
      return fuzzy ? bySound(head, words) : undefined
    }

    const sentence = trimAll(text)
    const direct = at(sentence)
    if (direct)
      return direct
    for (const filler of phrases.list('beforeCallingHer')) {
      if (!lowerAscii(sentence).startsWith(filler))
        continue
      const after = at(trimAll(sentence.slice(filler.length)))
      if (after)
        return after
    }
    return undefined
  }
}

/**
 * What a heard sentence means to the local rules (`natsume-listen/rules.lua`). What nothing can do here
 * (search, quit an application, the weather, "on top", quit her) is still known, so that no model is asked.
 * A judgement is data; `actions.ts` does it. The words are in `command-phrases.json`.
 */
import type { Phrases } from './phrases'
import type { Shortcut, Vocabulary } from './vocabulary'
import type { SplitWakeWord } from './wake-word'

import { byteLength, isAscii, isRecord, lowerAscii, squash, stringsOf, stripTail, trimSpace } from './text'

export type Action =
  | { type: 'natsume', command: string }
  | { type: 'shortcut', shortcut: Shortcut }
  | { type: 'reload' }
  | { type: 'reminders' }
  | { type: 'media', command: string }
  | { type: 'open-app', name: string }
  | { type: 'cannot' }

/** The rule that matched. It says nothing about the words, so it can go to the log. */
export type Route = 'shortcut' | 'study' | 'media' | 'mute' | 'reload' | 'command' | 'reminders' | 'weather' | 'search' | 'open' | 'quit'

/** `do` shows a preview first, `now` runs at once. The label is what the preview shows. */
export type Judgement =
  | { kind: 'none' }
  | { kind: 'do' | 'now', route: Route, label: string, action: Action }

export interface RuleDeps {
  vocabulary: Vocabulary
  phrases: Phrases
  splitWakeWord: SplitWakeWord
  /** `listen.shortcutFuzz`. */
  shortcutFuzz: () => number
}

type Command = Exclude<Judgement, { kind: 'none' }>

const NONE: Judgement = { kind: 'none' }

const DIGITS: Readonly<Record<string, number>> = { '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 }
const MINUTES_IN_CHINESE = '([一二两三四五六七八九十]+)[ \\t\\n\\v\\f\\r]*分'
const PUNCTUATION = ['，', '。', '！', '？', '、', '…', '～', ',', '.', '!', '?', '~', ' ']
const MEDIA_PUNCTUATION = ['。', '，', '、', '！', '？', '…', '～', '：']

/** Commands of hers that only Hammerspoon could carry out. */
const CANNOT_OF_HERS: ReadonlySet<string> = new Set(['top', 'desktop', 'quit'])

function cannot(route: Route): Judgement {
  return { kind: 'now', route, label: '做不了', action: { type: 'cannot' } }
}

function command(route: Route, label: string, natsume: string): Judgement {
  return { kind: 'do', route, label, action: { type: 'natsume', command: natsume } }
}

/** Whether the word is in the sentence. English words ignore case. */
function says(sentence: string, word: string): boolean {
  return isAscii(word) ? lowerAscii(sentence).includes(lowerAscii(word)) : sentence.includes(word)
}

/** Whether the sentence starts with an action word. An English one counts at the start only. */
function startsVerb(sentence: string, words: readonly string[]): boolean {
  const lowered = lowerAscii(sentence)
  return words.some(word => isAscii(word) ? lowered.startsWith(lowerAscii(word)) : sentence.includes(word))
}

/** The name after an English verb. It needs a space, or a capital letter right after a one-word verb. */
function englishObject(sentence: string, verbs: readonly string[]): string | undefined {
  const lowered = lowerAscii(sentence)
  const polite = /^please[ \t\n\v\f\r]+/.exec(lowered)?.[0] ?? /^can you[ \t\n\v\f\r]+/.exec(lowered)?.[0] ?? ''
  for (const verb of verbs) {
    const head = polite + verb
    if (lowered.startsWith(head)) {
      const gap = /^[ \t\n\v\f\r]+/.exec(lowered.slice(head.length))?.[0]
      if (gap !== undefined && head.length + gap.length < sentence.length)
        return sentence.slice(head.length + gap.length).replace(/^the[ \t\n\v\f\r]+/, '')
    }
    // Recognition also writes them as one word: "OpenNetEase Music".
    if (!verb.includes(' ') && polite === '' && lowered.startsWith(verb) && /^[A-Z]/.test(sentence.slice(verb.length)))
      return sentence.slice(verb.length)
  }
  return undefined
}

/** What follows "open", "quit", or "search". A Chinese verb may touch the name. */
function objectOf(sentence: string, words: readonly string[]): string | undefined {
  const chinese = words.filter(word => !isAscii(word)).sort((a, b) => byteLength(b) - byteLength(a))
  for (const word of chinese) {
    if (!sentence.startsWith(word))
      continue
    const rest = sentence.slice(word.length).replace(/^[ \t\n\v\f\r]+/, '')
    if (rest !== '')
      return rest
  }
  return englishObject(sentence, words.filter(isAscii).map(lowerAscii))
}

export function createRules({ vocabulary, phrases, splitWakeWord, shortcutFuzz }: RuleDeps): (raw: string) => Judgement {
  function minutes(sentence: string, focus: Record<string, unknown>): number {
    const durations = isRecord(focus.duration) ? focus.duration : {}
    for (const [word, value] of Object.entries(durations)) {
      if (sentence.includes(word))
        return Number(value)
    }
    const digits = /[0-9]+/.exec(sentence)
    if (digits)
      return Number(digits[0])
    for (const match of sentence.matchAll(new RegExp(MINUTES_IN_CHINESE, 'g'))) {
      const word = match[1]!
      const ten = word.indexOf('十')
      if (ten >= 0) {
        const high = word.slice(0, ten)
        const low = word.slice(ten + 1)
        const tens = high === '' ? 1 : DIGITS[high]
        const units = low === '' ? 0 : DIGITS[low]
        if (tens !== undefined && units !== undefined)
          return tens * 10 + units
      }
      else {
        const units = DIGITS[word]
        if (units !== undefined)
          return units
      }
    }
    return Number(focus.noDuration) || 25
  }

  /** "Focus for half an hour", "stop focusing". */
  function study(sentence: string): Judgement | undefined {
    const focus = phrases.section('focus')
    if (!stringsOf(focus.mentions).some(word => sentence.includes(word)) || byteLength(sentence) > 30)
      return undefined
    if (stringsOf(focus.stop).some(word => sentence.includes(word)))
      return command('study', '不专注了', 'studyStop')
    const length = minutes(sentence, focus)
    return command('study', `专注 ${length} 分钟`, `study:${length}`)
  }

  /** Only a whole sentence: without a head, a tail, and an object word, it is a word of the table. */
  function media(sentence: string): Judgement | undefined {
    let rest = MEDIA_PUNCTUATION.reduce((text, mark) => text.replaceAll(mark, ''), squash(sentence))
    if (rest === '' || byteLength(rest) > 30)
      return undefined
    const table = new Map<string, string>()
    for (const [name, value] of Object.entries(phrases.section('media'))) {
      for (const phrase of stringsOf(isRecord(value) ? value.phrasing : undefined))
        table.set(squash(phrase), name)
    }
    const objects = phrases.list('mediaObjects')
    const heads = [...phrases.list('beforeMedia'), ...objects]
    const tails = [...phrases.list('afterMedia'), ...objects]
    let cut = true
    while (!table.has(rest) && cut && rest !== '') {
      cut = false
      for (const word of heads) {
        if (rest.length > word.length && rest.startsWith(word)) {
          rest = rest.slice(word.length)
          cut = true
        }
      }
      for (const word of tails) {
        if (rest.length > word.length && rest.endsWith(word)) {
          rest = rest.slice(0, rest.length - word.length)
          cut = true
        }
      }
    }
    const found = table.get(rest)
    return found === undefined ? undefined : mediaJudgement(phrases, found)
  }

  /** Without punctuation and the particles at the end, to compare a whole sentence with one word. */
  function plain(sentence: string): string {
    let out = PUNCTUATION.reduce((text, mark) => text.replaceAll(mark, ''), sentence)
    const tails = [...stringsOf(phrases.section('fillerWords').confirmation), '了']
    let cut = true
    while (cut && out !== '') {
      cut = false
      for (const word of tails) {
        if (out.length > word.length && out.endsWith(word)) {
          out = out.slice(0, out.length - word.length)
          cut = true
        }
      }
    }
    return out
  }

  function wantsReminders(sentence: string): boolean {
    // "Open Reminders" wants the application.
    if (startsVerb(sentence, phrases.list('open')) || startsVerb(sentence, phrases.list('turnOff')))
      return false
    const words = phrases.section('viewTodos')
    const lowered = lowerAscii(sentence)
    if (stringsOf(words.english).some(word => lowered.includes(lowerAscii(word))))
      return !stringsOf(words.englishActuallyAdd).some(no => lowered.startsWith(lowerAscii(no)))
    if (stringsOf(words.mentions).some(word => sentence.includes(word)))
      return !stringsOf(words.actuallyAdd).some(no => sentence.includes(no)) && byteLength(sentence) <= 60
    return false
  }

  /** A question about the weather. A search or "open the weather app" is not one. */
  function weather(sentence: string): Judgement | undefined {
    if (byteLength(sentence) > 45)
      return undefined
    const words = phrases.section('weather')
    const elsewhere = [...phrases.list('open'), ...phrases.list('turnOff'), ...phrases.list('search'), ...stringsOf(words.notHere)]
    if (elsewhere.some(word => says(sentence, word)) || !stringsOf(words.mentions).some(word => says(sentence, word)))
      return undefined
    return cannot('weather')
  }

  return (raw) => {
    let sentence = trimSpace(stripTail(raw))
    const whole = sentence
    // A leading wake word goes first: she may be named while the key is held.
    let called = false
    const split = splitWakeWord(sentence)
    if (split && split.rest !== '') {
      sentence = split.rest
      called = true
    }
    const toHer = (short: boolean): boolean => called || sentence.includes('夏目') || short

    // The whole sentence first: a shortcut may start with her name.
    const shortcut = vocabulary.shortcut(whole, shortcutFuzz()) ?? vocabulary.shortcut(sentence, shortcutFuzz())
    if (shortcut)
      return { kind: 'do', route: 'shortcut', label: `快捷指令「${shortcut.say}」`, action: { type: 'shortcut', shortcut } }
    const focus = study(sentence) ?? media(sentence)
    if (focus)
      return focus

    if (phrases.list('negation').some(word => sentence.includes(word))) {
      // "Do not make a sound" mutes. No other command of hers counts in a negation.
      for (const word of phrases.list('muteOnNegation')) {
        if (sentence.includes(word) && toHer(byteLength(sentence) <= byteLength(word) + 12))
          return command('mute', '夏目静音', 'mute')
      }
    }
    else {
      for (const word of phrases.list('reload')) {
        if (sentence.includes(word) && toHer(lowerAscii(sentence).includes('hammerspoon') || byteLength(sentence) <= byteLength(word) + 6))
          return { kind: 'do', route: 'reload', label: '重载 Hammerspoon', action: { type: 'reload' } }
      }
      // "Come out" is easy to hear by mistake: without her name it must be the whole sentence.
      const show = (word: string): boolean => {
        if (called || sentence.includes('夏目'))
          return byteLength(sentence.replaceAll('夏目', '')) <= byteLength(word) + 6
        return plain(sentence) === plain(word)
      }
      for (const [phrase, name] of phrases.pairs('natsumeCommands')) {
        if (sentence.includes(phrase) && toHer(byteLength(sentence) <= byteLength(phrase) + 6) && (name !== 'show' || show(phrase)))
          return CANNOT_OF_HERS.has(name) ? cannot('command') : command('command', `夏目${phrase}`, name)
      }
    }

    if (wantsReminders(sentence))
      return { kind: 'now', route: 'reminders', label: '看今天的待办', action: { type: 'reminders' } }
    const forecast = weather(sentence)
    if (forecast)
      return forecast

    const search = phrases.list('search')
    if (search.includes(sentence) || objectOf(sentence, search) !== undefined)
      return cannot('search')
    const app = objectOf(sentence, phrases.list('open'))
    if (app !== undefined) {
      // There is no list of applications: the system opens what was said, or what the vocabulary means by it.
      return openJudgement(vocabulary.alias(app) ?? app)
    }
    if (objectOf(sentence, phrases.list('turnOff')) !== undefined)
      return cannot('quit')
    return NONE
  }
}

/** Opens or switches to an application, for the local rules and for DeepSeek. */
export function openJudgement(name: string): Command {
  return { kind: 'do', route: 'open', label: `打开 ${name}`, action: { type: 'open-app', name } }
}

/** A media command. Its label is its name in the table. */
export function mediaJudgement(phrases: Phrases, name: string): Judgement | undefined {
  const entry = phrases.section('media')[name]
  if (!isRecord(entry) || typeof entry.name !== 'string')
    return undefined
  return { kind: 'do', route: 'media', label: entry.name, action: { type: 'media', command: name } }
}

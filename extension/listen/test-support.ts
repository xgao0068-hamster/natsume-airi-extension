/** The words of the repository, a small pinyin table, and ports that only write down what was asked. */
import type { ListenConfig } from './config'
import type { PickResult } from './deepseek'
import type { MediaOutcome } from './media'
import type { ReminderService } from './reminders'
import type { Judgement } from './rules'
import type { Skill } from './skills'
import type { VocabularyFiles } from './vocabulary'

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { FakeTime } from '../watch/test-support'
import { createActions } from './actions'
import { DEFAULT_LISTEN_CONFIG } from './config'
import { Hearer } from './hear'
import { Phrases } from './phrases'
import { Pinyin } from './pinyin'
import { createRules } from './rules'
import { Turn } from './turn'
import { Vocabulary } from './vocabulary'
import { createWakeSplit } from './wake-word'

const HERE = dirname(fileURLToPath(import.meta.url))
export const LISTEN_DIR = join(HERE, '..', 'legacy-fixtures', 'plugins', 'natsume-listen')

/** A file of `natsume-listen`, as the frozen copy of the Lua side has it. */
export const luaFile = (name: string): string => readFileSync(join(LISTEN_DIR, name), 'utf8')

export const phrasesText = (): string => readFileSync(join(HERE, 'command-phrases.json'), 'utf8')

/** The table of `framework.lua` of the Lua specs (tag `hammerspoon-last`). */
const SOUNDS: Record<string, string> = {
  xia: '夏下霞', mu: '目木沐幕', xiang: '项', mo: '末', bu: '部', fang: '方', she: '设', zhi: '置',
  wang: '网', yi: '易', yun: '云', yuan: '元', yin: '音', le: '乐', ti: '提', xing: '醒', shi: '事市', wei: '微',
  xin: '信', bo: '博', bai: '百', du: '度', pan: '盘判', si: '四', ji: '季记', da: '打大', kai: '开', bian: '变',
  bi: '笔', jin: '今', tian: '天', mei: '没', chu: '出', lai: '来', wo: '我', gen: '跟', shuo: '说', guo: '过',
  xiao: '小', ma: '马', zai: '载', tong: '统', xi: '系', ke: '课', biao: '表',
}
export const PINYIN_TABLE: Record<string, string> = Object.fromEntries(
  Object.entries(SOUNDS).flatMap(([sound, chars]) => Array.from(chars, char => [char, sound])),
)

export interface MemoryFiles extends VocabularyFiles {
  content: Map<string, string>
  /** While it is set, a write throws it. */
  failWith?: string
}

export function memoryFiles(initial: Record<string, string> = {}): MemoryFiles {
  const files: MemoryFiles = {
    content: new Map(Object.entries(initial)),
    read: path => files.content.get(path),
    write(path, text) {
      if (files.failWith !== undefined)
        throw new Error(files.failWith)
      files.content.set(path, text)
    },
  }
  return files
}

export const VOCABULARY_PATH = '/home/user/voice-vocabulary.json'

export interface RigOptions {
  skills?: Skill[]
  config?: Partial<ListenConfig>
}

/** Everything of this part, wired as the process will wire it. */
export function createRig(vocabularyText: string, options: RigOptions = {}) {
  const calls: string[] = []
  const logs: { event: string, fields: Record<string, unknown> }[] = []
  const time = new FakeTime()
  const config: ListenConfig = { ...DEFAULT_LISTEN_CONFIG, ...options.config }
  const log = (event: string, fields: Record<string, unknown> = {}): void => {
    logs.push({ event, fields })
  }

  const pinyin = new Pinyin(PINYIN_TABLE)
  const files = memoryFiles({ [VOCABULARY_PATH]: vocabularyText })
  const vocabulary = new Vocabulary({ files, path: VOCABULARY_PATH, seedPath: join(LISTEN_DIR, 'voice-vocabulary.json'), pinyin, log })
  vocabulary.load()
  const phrases = new Phrases(log)
  phrases.load(phrasesText())
  const split = createWakeSplit({ vocabulary, phrases, pinyin, fuzz: () => config.wakeFuzz })
  const judge: (text: string) => Judgement = createRules({ vocabulary, phrases, splitWakeWord: split, shortcutFuzz: () => config.shortcutFuzz })

  const reactions: { kind: string, line?: string, feedback?: string }[] = []
  const turn = new Turn({
    time,
    log,
    maxSeconds: () => config.turnMax,
    sink: {
      turn: event => calls.push(`turn ${event}`),
      react: (kind, line, reactOptions) => {
        reactions.push({ kind, line, feedback: reactOptions?.feedback })
        calls.push(`react ${kind} ${line ?? ''}`)
      },
    },
  })

  const rig = {
    calls,
    logs,
    reactions,
    time,
    config,
    files,
    vocabulary,
    phrases,
    pinyin,
    split,
    judge,
    turn,
    reminders: undefined as ReminderService | undefined,
    picked: { failure: 'none' } as PickResult,
    /** What `media-control.js` answers. */
    mediaOutcome: 'done' as MediaOutcome,
    /** The card before a command cannot be shown. */
    hidden: false,
  }
  const ports = {
    command: (command: string) => void calls.push(`command ${command}`),
    openApp: (name: string, done: (opened: boolean) => void) => {
      calls.push(`open ${name}`)
      done(name !== '没有这个应用')
    },
    openUrl: (url: string) => void calls.push(`url ${url}`),
    openFile: (path: string) => void calls.push(`file ${path}`),
    runShortcut: (name: string, done: (worked: boolean) => void) => {
      calls.push(`shortcut ${name}`)
      done(true)
    },
    reload: () => void calls.push('reload'),
    media: (command: string, done: (outcome: MediaOutcome) => void) => {
      calls.push(`media ${command}`)
      done(rig.mediaOutcome)
    },
    reminders: () => rig.reminders,
    home: '/home/user',
  }
  const run = createActions({
    ...ports,
    react: (kind, line, reactOptions) => turn.react(kind, line, reactOptions),
    note: text => void calls.push(`tip ${text}`),
  })
  const hearer = new Hearer({
    ...ports,
    judge,
    phrases,
    turn,
    time,
    log,
    config: () => config,
    reduceMotion: () => false,
    hidden: () => rig.hidden,
    alias: name => vocabulary.alias(name),
    skills: () => options.skills ?? [],
    pick: async () => rig.picked,
    tip: {
      show: (kind, text) => void calls.push(`${kind === 'note' ? 'tip' : kind} ${text}`),
      hide: () => {},
      preview: (_heard, label) => void calls.push(`preview ${label}`),
    },
  })

  /** The judgement of a sentence, and what it does when it runs. */
  function does(text: string): string[] {
    const judged = judge(text)
    calls.length = 0
    if (judged.kind !== 'none')
      run(judged.action)
    return [...calls]
  }

  return Object.assign(rig, { run, hearer, does })
}

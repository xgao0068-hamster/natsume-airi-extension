/**
 * The Japanese form of a Chinese line. It is the port of `hammerspoon/plugins/natsume/ja.lua`: the bubble
 * stays Chinese, and the voice says this. A line with no Japanese form is not spoken.
 *
 * The ways to say one sentence, the parts of the day, and the readings of application names come from
 * `japanese-lines.json`, the same file that Hammerspoon reads. The two tables below are a copy of the
 * ones in `ja.lua`, and `lua-contract.test.ts` keeps them the same.
 */
import data from '../../hammerspoon/plugins/natsume/japanese-lines.json'

/** Whole sentences. */
export const LINES: Readonly<Record<string, string>> = Object.freeze({
  '……嗯，你说。': '……うん、どうぞ。',
  '等一下。': 'ちょっと待って。',
  '窗口放左边了。': 'ウィンドウ、左に寄せたよ。',
  '好了。': 'できたよ。',
  '这个我做不了。': 'それは無理。',
  '……再说一遍。': '……もう一回言って。',
  '……别说了。': '……もういいから。',
  '……这有什么。': '……別に、大したことじゃない。',
  '真的要删？说确定。': '本当に消す？「確定」って言って。',
  '……别闹。': '……やめて。',
  '……干什么。': '……なに？',
  '……在呢。': '……いるよ。',
  '……在呢，什么事？': '……いるよ。なに？',
  '嗯？': 'ん？',
  '……别摸头。': '……頭、撫でないで。',
  '那我待在前面。': 'じゃあ、前にいるね。',
  '回桌面了。': 'デスクトップに戻るね。',
  '……来了。': '……来たよ。',
  '……这样？': '……こんな感じ？',
  '回原来大小了。': '元の大きさに戻したよ。',
  '……那我不出声了。': '……じゃあ、黙ってる。',
  '……嗯，听得到吗？': '……ん、聞こえる？',
  '切过去了。': '切り替えたよ。',
  '复制好了。': 'コピーしたよ。',
  '贴上了。': '貼り付けたよ。',
  '放回剪贴板了。': 'クリップボードに戻したよ。',
  '颜色复制好了。': '色、コピーしたよ。',
  '打开了。': '開いたよ。',
  '在访达里找到了。': 'Finderで見つけたよ。',
  '在 Warp 里打开了。': 'Warpで開いたよ。',
  '去搜了。': '検索するね。',
  '这个打不开。': 'これは開けない。',
  '取色要先给屏幕录制权限。': '色を取るには、画面収録の許可が要るよ。',
  '你看一眼，按回车。': '確認して、エンターね。',
  '这句我拿不准，你看一眼。': 'ちょっと自信ない。確認して。',
  '网络有点慢，你看一眼。': 'ネットが遅いみたい。確認して。',
  '是这个吗？按回车。': 'これでいい？エンターね。',
  '要搜这个吗？按回车。': 'これで検索する？エンターね。',
  '要关掉吗？按回车。': '閉じていい？エンターね。',
  '没听成，再试一次。': 'うまく聞き取れなかった。もう一回。',
  '麦克风没有声音，检查一下权限。': 'マイクの音が入ってないよ。許可を確認して。',
  '太短了，没听到。': '短すぎて、聞こえなかった。',
  '改完保存就好。': '直したら保存してね。',
  '这个快捷指令没跑起来。': 'そのショートカット、動かなかった。',
  '记下了。': 'メモしたよ。',
  '今天没有到期的事。': '今日は期限のもの、ないよ。',
})

/** Sentences with a name in them: a Lua pattern, the Japanese, and the Japanese for a name that cannot be said. */
export const PATTERNS: ReadonlyArray<readonly [string, string, string?]> = Object.freeze([
  ['^打开 (.+) 了。$', '%1を開いたよ。', 'アプリ、開いたよ。'],
  ['^打不开 (.+)。$', '%1は開けない。', 'そのアプリは開けない。'],
  ['^关掉了 (.+)。$', '%1を閉じたよ。', 'アプリ、閉じたよ。'],
  ['^强制结束了 (.+)。$', '%1を強制終了したよ。', 'アプリ、強制終了したよ。'],
  ['^(.+) 没结束掉。$', '%1、終わらなかった。', 'アプリ、終わらなかった。'],
  ['^今天还有 (%d+) 件事。$', '今日はあと%1件。'],
  ['^到点了：.+$', '時間だよ。'],
] as const)

/**
 * A Lua pattern as a regular expression. Only the part of the syntax that the line tables use is known:
 * anchors, `.`, `%d`, an escaped punctuation mark, groups, and the three greedy repeats. Anything else
 * throws, so a new pattern is not read in a wrong way without a word.
 */
export function luaPattern(pattern: string): RegExp {
  const chars = [...pattern]
  let out = ''
  for (let i = 0; i < chars.length; i += 1) {
    const char = chars[i]!
    if (char === '%') {
      const next = chars[i += 1]
      if (next === 'd')
        out += '[0-9]'
      else if (next !== undefined && /^[!-/:-@[-`{-~]$/.test(next))
        out += `\\${next}`.replace(/^\\([!"#%&',\-:;<=>@_`~])$/, '$1')
      else
        throw new Error('unsupported Lua pattern')
    }
    else if (char === '.') {
      out += '[\\s\\S]'
    }
    else if ((char === '^' && i === 0) || (char === '$' && i === chars.length - 1) || '()+*?'.includes(char)) {
      out += char
    }
    else if (char === '[' || char === '-') {
      throw new Error('unsupported Lua pattern')
    }
    else {
      out += /[\\^$|{}\]]/.test(char) ? `\\${char}` : char
    }
  }
  return new RegExp(out, 'u')
}

/** A way to say a sentence. With `periods` it is only picked in one of those parts of the day. */
type Way = string | { periods?: string | string[], say?: string | string[] }

export interface LineData {
  periods: Record<string, string>
  sentences: Record<string, Way | Way[]>
  patterns: Array<{ chinese: string, japanese: Way | Way[], nameless?: Way | Way[] }>
  names: Record<string, string>
}

interface Candidate { text: string, when?: string[] }

function expand(list: Way | Way[] | undefined): Candidate[] {
  if (list === undefined)
    return []
  return (Array.isArray(list) ? list : [list]).flatMap((item): Candidate[] => {
    if (typeof item === 'string')
      return [{ text: item }]
    const when = typeof item.periods === 'string' ? [item.periods] : item.periods
    const says = typeof item.say === 'string' ? [item.say] : item.say ?? []
    return says.map(text => ({ text, ...(when ? { when } : {}) }))
  })
}

/** The minutes of a day from which to which a part of the day goes. It may go over midnight. */
function span(text: string): [number, number] | undefined {
  const match = /^\s*(\d\d?):(\d\d)\s*-\s*(\d\d?):(\d\d)\s*$/.exec(text)
  if (!match)
    return undefined
  return [Number(match[1]) * 60 + Number(match[2]), Number(match[3]) * 60 + Number(match[4])]
}

const mod = (value: number) => ((value % 1440) + 1440) % 1440
/** Lua trims ASCII white space only, so an ideographic space stays. */
const trim = (text: string) => text.replace(/^[\t\n\v\f\r ]+|[\t\n\v\f\r ]+$/g, '')
const HAN = /[\u{3400}-\u{9FFF}\u{F900}-\u{FAFF}\u{20000}-\u{3FFFF}]/u

export interface JapaneseOptions {
  data?: LineData
  /** Whether the ways of one sentence take turns. Off: always the first one. */
  vary?: () => boolean
  /** A number from 0 to 1. */
  random?: () => number
  now?: () => Date
}

export class Japanese {
  private readonly data: LineData
  private readonly last = new Map<string, string>()

  constructor(private readonly options: JapaneseOptions = {}) {
    this.data = options.data ?? data as unknown as LineData
  }

  periods(now: Date): Set<string> {
    const minute = now.getHours() * 60 + now.getMinutes()
    const out = new Set<string>()
    for (const [name, text] of Object.entries(this.data.periods)) {
      const found = span(text)
      if (!found)
        continue
      const [start, end] = found
      const length = mod(end - start) === 0 ? 1440 : mod(end - start)
      if (mod(minute - start) < length)
        out.add(name)
    }
    return out
  }

  /** The sentences that have ways of their own in the data. */
  sentences(): string[] {
    return Object.keys(this.data.sentences)
  }

  /** A name in the Japanese reading, or `undefined` for a Chinese name that has none. */
  name(text: string): string | undefined {
    const reading = this.data.names[text]
    if (typeof reading === 'string' && reading !== '')
      return reading
    return HAN.test(text) ? undefined : text
  }

  /** The Japanese of one line, or `undefined` when it has none. */
  say(text: string): string | undefined {
    const line = trim(text)
    const now = this.options.now?.() ?? new Date()
    if (Object.hasOwn(this.data.sentences, line)) {
      const picked = this.pick(this.data.sentences[line], line, now)
      if (picked !== undefined)
        return picked
    }
    if (Object.hasOwn(LINES, line))
      return LINES[line]
    for (const item of this.data.patterns) {
      const pattern = luaPattern(item.chinese)
      if (!pattern.test(line))
        continue
      const picked = this.pick(item.japanese, item.chinese, now)
      if (picked === undefined)
        continue
      const filled = this.fill(line, pattern, picked)
      if (filled !== undefined)
        return filled
      const nameless = this.pick(item.nameless, `${item.chinese}#nameless`, now)
      if (nameless !== undefined)
        return nameless
    }
    for (const [chinese, japanese, nameless] of PATTERNS) {
      const pattern = luaPattern(chinese)
      if (pattern.test(line))
        return this.fill(line, pattern, japanese) ?? nameless
    }
    return undefined
  }

  /** Each Japanese form that a line may get. It is for the synthesis ahead of time. */
  all(text: string): string[] {
    const line = trim(text)
    const out: string[] = []
    if (Object.hasOwn(this.data.sentences, line))
      out.push(...expand(this.data.sentences[line]).map(item => item.text))
    if (out.length > 0)
      return out
    if (Object.hasOwn(LINES, line))
      return [LINES[line]!]
    for (const item of this.data.patterns) {
      const pattern = luaPattern(item.chinese)
      if (!pattern.test(line))
        continue
      let unsayable = false
      for (const candidate of expand(item.japanese)) {
        const filled = this.fill(line, pattern, candidate.text)
        if (filled === undefined)
          unsayable = true
        else
          out.push(filled)
      }
      if (unsayable)
        out.push(...expand(item.nameless).map(candidate => candidate.text))
      if (out.length > 0)
        return out
    }
    for (const [chinese, japanese, nameless] of PATTERNS) {
      const pattern = luaPattern(chinese)
      if (pattern.test(line)) {
        const said = this.fill(line, pattern, japanese) ?? nameless
        return said === undefined ? [] : [said]
      }
    }
    return out
  }

  /** One of the ways of a part of a sentence that is put together, such as the greeting. */
  pickWay(list: Way | Way[] | undefined, key: string, now: Date): string | undefined {
    return this.pick(list, key, now)
  }

  private pick(list: Way | Way[] | undefined, key: string, now: Date): string | undefined {
    const here = this.periods(now)
    const candidates = expand(list)
      .filter(item => !item.when || item.when.some(name => here.has(name)))
      .map(item => item.text)
    if (candidates.length === 0)
      return undefined
    let picked = candidates[0]!
    if (candidates.length > 1 && (this.options.vary?.() ?? true)) {
      const others = candidates.filter(item => item !== this.last.get(key))
      const pool = others.length > 0 ? others : candidates
      picked = pool[Math.min(pool.length - 1, Math.floor((this.options.random ?? Math.random)() * pool.length))]!
    }
    this.last.set(key, picked)
    return picked
  }

  /** Fills `%1`, `%2` of the template with the captures. It is `undefined` when a name cannot be said. */
  private fill(line: string, pattern: RegExp, template: string): string | undefined {
    const match = pattern.exec(line)
    if (!match)
      return undefined
    const whole = match[0]
    const captures = match.length > 1 ? match.slice(1) : [whole]
    let unsayable = false
    const said = template.replace(/%([\s\S])/g, (found, char: string) => {
      if (!/^\d$/.test(char))
        return char === '%' ? '%' : found
      const capture = char === '0' ? whole : captures[Number(char) - 1]
      if (capture === undefined)
        return found
      const name = this.name(capture)
      if (name === undefined)
        unsayable = true
      return name ?? ''
    })
    if (unsayable)
      return undefined
    return line.slice(0, match.index) + said + line.slice(match.index + whole.length)
  }
}

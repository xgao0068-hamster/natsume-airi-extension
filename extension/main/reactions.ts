/**
 * The rules for how she reacts to an answer of the official app: which face, how long the mouth
 * moves, and what the bubble says. Everything here is pure, so the tests need no clock and no stage.
 *
 * The official channel sends the whole answer at once. It has no sound level and no face mark: the
 * marks are removed before the answer reaches the channel. So the face comes from the words of the
 * answer, by the table below, and the mouth is an estimate. When the words say nothing clear, there is
 * no change of face. The stage returns to the plain face by itself after a few seconds.
 */

import type { FaceName, TriggerName } from '../shared'

export type { FaceName }

export interface FaceRule {
  face: FaceName
  /** The words that point to this face. A text that matches the words of two rules has no clear face. */
  words: readonly RegExp[]
}

/**
 * The table. It is a list of plain words, written for this extension. A rule is a hint and not a
 * reading of feelings: it only matches clear words, and a mixed text matches nothing.
 */
export const FACE_RULES: readonly FaceRule[] = Object.freeze([
  { face: 'smile', words: [new RegExp('哈哈|开心|太好了|搞定|成功|完成了|已完成|没问题|\\bdone\\b|\\bsuccess', 'i'), new RegExp('[😀😄😊🙂]', 'u')] },
  { face: 'sad', words: [new RegExp('失败|出错|报错|无法|做不到|没能|抱歉|对不起|遗憾|\\bfailed\\b|\\berror\\b|\\bsorry\\b|\\bunable\\b', 'i'), new RegExp('[😢😭😞]', 'u')] },
  { face: 'surprised', words: [new RegExp('没想到|居然|竟然|真的假的|\\bwow\\b|\\bsurpris', 'i'), new RegExp('[!！][?？]|[?？][!！]'), new RegExp('[😮😲]', 'u')] },
  { face: 'shy', words: [new RegExp('不好意思|害羞|夸奖')] },
  { face: 'angry', words: [new RegExp('生气|气死|岂有此理|\\bangry\\b|\\bfurious\\b', 'i')] },
  { face: 'sleepy', words: [new RegExp('好困|困了|晚安|睡觉|睡吧|\\bsleepy\\b|\\bgood night\\b', 'i')] },
  { face: 'smug', words: [new RegExp('得意|厉害吧|看我的|难不倒|小菜一碟|当然啦')] },
  { face: 'speechless', words: [new RegExp('无语|服了|真是的')] },
  { face: 'disgust', words: [new RegExp('嫌弃|恶心|才不要|离我远点')] },
  { face: 'aggrieved', words: [new RegExp('委屈|冤枉|欺负')] },
  { face: 'worried', words: [new RegExp('担心|小心|注意身体|别太累|要紧吗')] },
  { face: 'puzzled', words: [new RegExp('奇怪|不太明白|没听懂|怎么回事|搞不懂')] },
  { face: 'serious', words: [new RegExp('重要|务必|必须|认真|严肃')] },
  { face: 'thinking', words: [new RegExp('让我想想|我想想|考虑一下|琢磨')] },
  { face: 'expectant', words: [new RegExp('期待|等不及|好想')] },
  { face: 'startled', words: [new RegExp('吓我|吓一跳|天哪|糟了|不好了')] },
  { face: 'awkward', words: [new RegExp('尴尬|呃|那个嘛')] },
  { face: 'relieved', words: [new RegExp('还好|松了口气|总算|放心了|没事了')] },
  { face: 'puffed', words: [new RegExp('哼[！!，,。…]')] },
  { face: 'pout', words: [new RegExp('不嘛|小气|偏不')] },
  { face: 'mischief', words: [new RegExp('嘿嘿|逗你的|偷偷告诉')] },
  { face: 'wink', words: [new RegExp('包在我身上|交给我|这是秘密')] },
  { face: 'bliss', words: [new RegExp('舒服|好吃|好喝|享受')] },
  { face: 'blank', words: [new RegExp('发呆|走神')] },
  { face: 'yawn', words: [new RegExp('哈欠')] },
  { face: 'dizzy', words: [new RegExp('头晕|晕了|转晕')] },
])

const thanks = new RegExp('谢谢|多谢|\\bthank', 'i')
const negatedCompletion = new RegExp('(?:没[有能法]?|未能?|不太?)(?:成功|完成|搞定)')
const negationBefore = new RegExp('(?:不|没|未|别)(?:有|会|能|太|是|再|要|用)?$')

/** True when the word at `index` has a word of negation right before it, as in "not failed". */
function negatedAt(text: string, index: number): boolean {
  return negationBefore.test(text.slice(Math.max(0, index - 3), index))
}

function hasWord(text: string, word: RegExp): boolean {
  const flags = word.flags.includes('g') ? word.flags : `${word.flags}g`
  for (const match of text.matchAll(new RegExp(word.source, flags))) {
    if (!negatedAt(text, match.index))
      return true
  }
  return false
}

const fenceLine = new RegExp('^([^`~]*)(`{3,}|~{3,})(.*)$')
const fenceMargin = /^(?:\s*>)*\s*(?:(?:[-+*]|\d+[.)])\s+)?$/
const introEnd = new RegExp('[:：]\\s*$')
// Restrict nonempty tags only when inferring a fence after ordinary prose.
const fenceLanguages = new Set([
  'js', 'jsx', 'javascript', 'ts', 'tsx', 'typescript', 'html', 'css', 'json', 'yaml', 'yml', 'sql',
  'sh', 'bash', 'zsh', 'shell', 'py', 'python', 'lua', 'go', 'rust', 'java', 'c', 'cpp', 'c++', 'c#', 'swift',
])
// Match equal runs of ticks on the same line. A lone tick stays literal.
const inlineCode = new RegExp('(?<!`)(`+)(?!`).+?(?<!`)\\1(?!`)', 'g')

function closingMarker(line: string): string {
  const [, prefix = '', marker = '', info = ''] = line.match(fenceLine) ?? []
  return !info.trim() && fenceMargin.test(prefix) ? marker : ''
}

// Keep UTF-16 offsets aligned with the original sentences, even for emoji. Pair the
// delimiters before clipping the bubble: the closing tick can be past its end.
function maskCode(text: string): string {
  if (!text.includes('`') && !text.includes('~~~'))
    return text
  const blank = (code: string) => ' '.repeat(code.length)
  // Index each possible closing line once. A longer run also closes shorter fences.
  const ticks: number[] = []
  const tildes: number[] = []
  const closingOffsets = (marker: string) => marker.startsWith('`') ? ticks : tildes
  for (const match of text.matchAll(/[^\r\n]+/g)) {
    const marker = closingMarker(match[0])
    const offsets = closingOffsets(marker)
    for (let width = 3; width <= marker.length; width++)
      offsets[width] = match.index
  }

  let fence = ''
  return text.replace(/[^\r\n]+/g, (line, offset: number) => {
    if (fence) {
      if (closingMarker(line).startsWith(fence))
        fence = ''
      return blank(line)
    }
    // Find the marker past inline code, but never mistake masked text for indentation.
    const prose = line.replace(inlineCode, blank)
    const [, prefix = '', marker = '', info = ''] = prose.match(fenceLine) ?? []
    if (!marker || info.includes(marker.charAt(0)))
      return prose
    const before = line.slice(0, prefix.length)
    // A sentence describing a marker can precede a separate code block.
    const tag = line.slice(prefix.length + marker.length).trim().toLowerCase()
    const hasCloser = (closingOffsets(marker)[marker.length] ?? -1) > offset
    if (fenceMargin.test(before) || introEnd.test(before) || (hasCloser && (!tag || fenceLanguages.has(tag)))) {
      fence = marker
      return prefix + blank(marker + info)
    }
    return prose
  })
}

/**
 * The face for a text, or `undefined` when no rule matches, when the rules point to more than one face,
 * or when the only words that match are negated.
 */
export function faceForText(text: string, reply = text): FaceName | undefined {
  const prose = maskCode(text)
  return faceForProse(prose, reply === text ? prose : maskCode(reply))
}

function faceForProse(text: string, reply: string): FaceName | undefined {
  const hits = new Set<FaceName>()
  for (const rule of FACE_RULES) {
    if (rule.words.some(word => hasWord(text, word)))
      hits.add(rule.face)
  }
  // Only the polite fallback needs context from outside the current sentence.
  if (hits.size === 0 && hasWord(text, thanks) && !negatedCompletion.test(reply))
    return 'smile'
  if (hits.size !== 1)
    return undefined
  return hits.values().next().value
}

/** The least time between two changes of face, in milliseconds. A change is not made for every sentence. */
export const FACE_MIN_GAP_MS = 6000

/** How long the stage keeps a face before it goes back to the plain one. It is the value of the stage. */
export const FACE_HOLD_MS = 8000

/** The most characters that the bubble shows. A longer answer is cut and ends with an ellipsis. */
export const BUBBLE_MAX_CHARS = 200

const speechBaseMs = 400
const speechPerCharMs = 160
const speechMinMs = 800
const speechMaxMs = 20_000

/**
 * A guess of how long she speaks, from the number of characters. It starts from the time that the
 * answer arrives. The voice of the official app may start later, and this does not try to match it.
 */
export function speechDurationMs(text: string): number {
  const chars = Array.from(text).length
  return Math.min(speechMaxMs, Math.max(speechMinMs, speechBaseMs + speechPerCharMs * chars))
}

/** How long the bubble stays: the time of the mouth and 0.3 seconds more, and at least 2.5 seconds. */
export function bubbleTtlMs(speechMs: number): number {
  return Math.min(60_000, Math.max(2500, speechMs + 300))
}

/** The text of the bubble: at most `BUBBLE_MAX_CHARS` characters, cut by characters and not by code units. */
export function bubbleText(text: string): string {
  const trimmed = text.trim()
  const chars = Array.from(trimmed)
  if (chars.length <= BUBBLE_MAX_CHARS)
    return trimmed
  return `${chars.slice(0, BUBBLE_MAX_CHARS - 1).join('').trimEnd()}…`
}

/** The same text again within this time is one answer that came twice, and it is shown once. */
export const DUPLICATE_WINDOW_MS = 3000
/** At most one bubble for the tool calls of a turn in this time. */
export const TOOL_BUBBLE_GAP_MS = 8000
export const TOOL_BUBBLE_TEXT = '我来办……'
export const TOOL_BUBBLE_TTL_MS = 2500
export const CHAT_NOT_FOUND_TEXT = '没能打开官方聊天，请在官方应用里打开聊天。'
/** The question could not go into the chat box, so it was copied for you to paste. */
export const QUESTION_COPIED_TEXT = '……没填进聊天框。问题放到剪贴板了，打开聊天按 ⌘V。'
/** The chat box holds words of yours, so the question did not go in. */
export const QUESTION_DRAFT_TEXT = '……聊天框里还有你没发的字。问题放到剪贴板了。'

const endsWithQuestion = new RegExp('[?？]$')
/** One sentence with its closing marks. */
const sentences = new RegExp('[^。！？!?.\\n]*[。！？!?.\\n]*', 'g')

/** An answer of at least this many characters changes its face on the way, when its sentences say so. */
export const LONG_ANSWER_CHARS = 40
/** The most changes of face in the middle of one answer. */
export const MAX_FACE_CHANGES = 2
/** The least time between two faces of one answer, in milliseconds. */
export const SENTENCE_FACE_GAP_MS = 2500

/**
 * What the stage is told, in order. The main layer turns each item into a stage message. An item with
 * `afterMs` comes that long after the answer.
 */
export type ReactionStep
  = | { kind: 'expression', name: FaceName, afterMs?: number, deferredFirst?: true }
    | { kind: 'bubble', text: string, ttlMs: number }
    | { kind: 'speech', durationMs: number }
    | { kind: 'trigger', name: TriggerName, afterMs?: number }

export interface ReactionState {
  /** The text and time of the last answer. */
  lastAnswer?: { text: string, at: number }
  lastFaceAt?: number
  lastFace?: FaceName
  lastToolAt?: number
}

/** The state of a new connection or a new quiet time: nothing is remembered. */
export function freshReactionState(): ReactionState {
  return {}
}

/** Only the first face of an answer observes the gap between answers. */
export function canStartFace(state: ReactionState, face: FaceName, now: number): boolean {
  if (state.lastFaceAt === undefined)
    return true
  const elapsed = now - state.lastFaceAt
  return elapsed >= FACE_MIN_GAP_MS && (state.lastFace !== face || elapsed >= FACE_HOLD_MS)
}

/**
 * Plans the reaction to one answer. It changes `state`. It returns no step for a repeat of the last
 * answer. The face is left out while the least gap has not passed, or when the same face is on already.
 */
export function planAnswer(state: ReactionState, text: string, now: number): ReactionStep[] {
  const shown = bubbleText(text)
  if (shown === '')
    return []
  const last = state.lastAnswer
  if (last && last.text === text && now - last.at < DUPLICATE_WINDOW_MS)
    return []
  state.lastAnswer = { text, at: now }

  const steps: ReactionStep[] = []
  const speechMs = speechDurationMs(shown)
  const trimmed = text.trim()
  const reply = maskCode(trimmed)
  const visible = shown.length < trimmed.length ? reply.slice(0, shown.length - 1) + '…' : reply
  const later = sentenceFaces(shown, speechMs, visible, reply)
  // A single cue after a code example belongs to its sentence, not the start of the example.
  const start = later[0]?.start ?? 0
  const afterCode = visible.slice(0, start) !== shown.slice(0, start)
  const face = afterCode ? undefined : faceForProse(reply, reply) ?? (later[0]?.afterMs === 0 ? later[0].face : undefined)
  let shownFace: FaceName | undefined
  if (face !== undefined && canStartFace(state, face, now)) {
    state.lastFaceAt = now
    state.lastFace = face
    shownFace = face
    steps.push({ kind: 'expression', name: face })
  }
  steps.push({ kind: 'bubble', text: shown, ttlMs: bubbleTtlMs(speechMs) })
  steps.push({ kind: 'speech', durationMs: speechMs })

  let lastShown = shownFace
  let lastMs = shownFace === undefined ? -SENTENCE_FACE_GAP_MS : 0
  let changes = 0
  for (const next of later) {
    if (changes >= MAX_FACE_CHANGES || next.afterMs === 0 || next.face === lastShown || next.afterMs - lastMs < SENTENCE_FACE_GAP_MS)
      continue
    steps.push({
      kind: 'expression', name: next.face, afterMs: next.afterMs,
      ...(afterCode && changes === 0 ? { deferredFirst: true } : {}),
    })
    lastShown = next.face
    lastMs = next.afterMs
    changes += 1
  }
  // She asked you something: after the last word she waits for the answer.
  if (endsWithQuestion.test(visible))
    steps.push({ kind: 'trigger', name: 'waiting', afterMs: speechMs })
  return steps
}

interface SentenceFace {
  face: FaceName
  start: number
  afterMs: number
}

/** The faces of the sentences of a long answer, each with the time at which its sentence is spoken. */
function sentenceFaces(shown: string, speechMs: number, visible: string, reply: string): SentenceFace[] {
  const total = Array.from(shown).length
  if (total < LONG_ANSWER_CHARS)
    return []
  const faces: SentenceFace[] = []
  let spoken = 0
  for (const match of shown.matchAll(sentences)) {
    const sentence = match[0]
    const face = faceForProse(visible.slice(match.index, match.index + sentence.length), reply)
    if (face !== undefined)
      faces.push({ face, start: match.index, afterMs: Math.round(speechMs * spoken / total) })
    spoken += Array.from(sentence).length
  }
  return faces
}

/** Plans the bubble for a tool call. It is rare: one in `TOOL_BUBBLE_GAP_MS`. */
export function planToolCall(state: ReactionState, now: number): ReactionStep[] {
  if (state.lastToolAt !== undefined && now - state.lastToolAt < TOOL_BUBBLE_GAP_MS)
    return []
  state.lastToolAt = now
  return [{ kind: 'bubble', text: TOOL_BUBBLE_TEXT, ttlMs: TOOL_BUBBLE_TTL_MS }]
}

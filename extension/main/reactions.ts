/**
 * The rules for how she reacts to an answer of the official app: which face, how long the mouth
 * moves, and what the bubble says. Everything here is pure, so the tests need no clock and no stage.
 *
 * The official channel sends the whole answer at once. It has no sound level and no face mark: the
 * marks are removed before the answer reaches the channel. So the face comes from the words of the
 * answer, by the table below, and the mouth is an estimate. When the words say nothing clear, there is
 * no change of face. The stage returns to the plain face by itself after a few seconds.
 */

/** The faces that the stage has. */
export type FaceName = 'smile' | 'sad' | 'angry' | 'surprised' | 'shy' | 'sleepy'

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
  { face: 'shy', words: [new RegExp('谢谢|多谢|不好意思|害羞|夸奖|\\bthank', 'i')] },
  { face: 'angry', words: [new RegExp('生气|气死|岂有此理|\\bangry\\b|\\bfurious\\b', 'i')] },
  { face: 'sleepy', words: [new RegExp('好困|困了|晚安|睡觉|睡吧|\\bsleepy\\b|\\bgood night\\b', 'i')] },
])

const negationBefore = new RegExp('(?:不|没|未|别)(?:有|会|能|太|是|再|要)?$')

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

/**
 * The face for a text, or `undefined` when no rule matches, when the rules point to more than one face,
 * or when the only words that match are negated.
 */
export function faceForText(text: string): FaceName | undefined {
  const hits = new Set<FaceName>()
  for (const rule of FACE_RULES) {
    if (rule.words.some(word => hasWord(text, word)))
      hits.add(rule.face)
  }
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
export const CHAT_NOT_FOUND_TEXT = '没找到官方的聊天窗口，请在官方应用里打开聊天。'

/** What the stage is told, in order. The main layer turns each item into a stage message. */
export type ReactionStep
  = | { kind: 'expression', name: FaceName }
    | { kind: 'bubble', text: string, ttlMs: number }
    | { kind: 'speech', durationMs: number }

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
  const face = faceForText(text)
  if (face !== undefined) {
    const gapPassed = state.lastFaceAt === undefined || now - state.lastFaceAt >= FACE_MIN_GAP_MS
    const sameStillOn = state.lastFace === face && state.lastFaceAt !== undefined && now - state.lastFaceAt < FACE_HOLD_MS
    if (gapPassed && !sameStillOn) {
      state.lastFaceAt = now
      state.lastFace = face
      steps.push({ kind: 'expression', name: face })
    }
  }
  const speechMs = speechDurationMs(shown)
  steps.push({ kind: 'bubble', text: shown, ttlMs: bubbleTtlMs(speechMs) })
  steps.push({ kind: 'speech', durationMs: speechMs })
  return steps
}

/** Plans the bubble for a tool call. It is rare: one in `TOOL_BUBBLE_GAP_MS`. */
export function planToolCall(state: ReactionState, now: number): ReactionStep[] {
  if (state.lastToolAt !== undefined && now - state.lastToolAt < TOOL_BUBBLE_GAP_MS)
    return []
  state.lastToolAt = now
  return [{ kind: 'bubble', text: TOOL_BUBBLE_TEXT, ttlMs: TOOL_BUBBLE_TTL_MS }]
}

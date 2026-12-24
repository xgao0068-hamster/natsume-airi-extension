/**
 * What she says when you call Raycast, and the times that go with it. All of it is here: the main layer picks
 * a line, and the voice process makes the sounds of all of them ahead of time.
 *
 * `zh` is the bubble, and `ja` is what she says.
 */

export interface Greeting {
  zh: string
  ja: string
}

export const GREETINGS = Object.freeze({
  /** From 6 to 11. */
  morning: [
    { zh: '早上好，主人。', ja: 'おはようございます、ご主人様。' },
    { zh: '早上好。您叫我了呢。', ja: 'おはようございます。お呼びですね。' },
    { zh: '一早就辛苦了。', ja: '朝からお疲れさまです。' },
  ],
  /** From 11 to 17. */
  day: [
    { zh: '您叫我吗？', ja: 'お呼びですか？' },
    { zh: '在的，主人。', ja: 'はい、ご主人様。' },
    { zh: '有什么吩咐吗？', ja: 'ご用でしょうか。' },
    { zh: '请吩咐吧。', ja: 'どうぞ、お申し付けください。' },
  ],
  /** From 17 to 23. */
  evening: [
    { zh: '晚上好，主人。', ja: 'こんばんは、ご主人様。' },
    { zh: '傍晚了，您辛苦了。', ja: 'こんばんは。お疲れさまです。' },
    { zh: '是，我在这里。', ja: 'はい、ここにおります。' },
  ],
  /** From 23 to 6. Each one has a word of care. */
  night: [
    { zh: '别熬得太晚哦。', ja: '夜更かしは、ほどほどに。' },
    { zh: '这么晚还在忙，辛苦了。', ja: '遅くまで、お疲れさまです。' },
    { zh: '小心别着凉了。', ja: 'お風邪を召しませんように。' },
  ],
  /** The first call of the day. */
  first: [
    { zh: '恭候您多时了。', ja: 'お待ちしておりました。' },
    { zh: '今天也请多关照。', ja: '今日もよろしくお願いします。' },
    { zh: '今天也让我侍奉您吧。', ja: '本日もお仕えいたします。' },
  ],
  /** The first call after a long time. */
  longAgo: [
    { zh: '欢迎回来。', ja: 'お帰りなさいませ。' },
    { zh: '有一阵子没叫我了呢。', ja: 'しばらくでしたね。' },
    { zh: '您又叫我了呢。', ja: 'また呼んでくださいましたね。' },
  ],
} as const satisfies Record<string, readonly Greeting[]>)
export type GreetingSlot = keyof typeof GREETINGS

/** Every line that she may say when you call, for the sounds that are made ahead of time. */
export const GREETING_JAPANESE: readonly string[] = Object.freeze(Object.values(GREETINGS).flatMap(lines => lines.map(line => line.ja)))

export const GREETING_TIMES = Object.freeze({
  /** A call within this time of the one before is the same call: she only nods and says nothing. */
  repeatMs: 20_000,
  /** After this long without a call she greets you as after a long time. */
  longGapMs: 3 * 60 * 60_000,
  /** The hours at which the parts of the day begin. The day of "the first call of the day" turns at `morning`. */
  morning: 6,
  day: 11,
  evening: 17,
  night: 23,
  /** A sound that is not there in this time is left for the next time: this time there is only the bubble. */
  soundWaitMs: 400,
  /** The longest wait to hear whether the official chat is answering. */
  chatStateWaitMs: 150,
})

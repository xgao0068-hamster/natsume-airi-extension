/**
 * Two things that she notices: late at night and still at it, and a command that fails again and again. The
 * port of these parts of `notice.lua` and `watch/notice.lua`. Whether the typing looks stuck comes from
 * `typing.ts`, or from Hammerspoon while it counts the keys.
 */
import type { WatchContext, Watcher } from '../context'

import { dayKey, duration, hm, minuteOfDay } from '../lines'

/** Away for this long ends a run of work. */
export const BREAK_SECONDS = 10 * 60
/** Late is from midnight to this minute of the day. */
export const LATE_END_MINUTE = 5 * 60
export const LATE_AGAIN_SECONDS = 5 * 60
export const FAIL_WINDOW = 10 * 60
export const SAME_TTY = 30 * 60
export const ANY_TTY = 15 * 60
/** For this long a click on her after the line about errors asks the model. */
export const CLAIM_SECONDS = 10
/** A line of these kinds that was just said takes the place of one of these. In seconds. */
export const CROWD: Readonly<Record<string, number>> = Object.freeze({ 'bedtime': 90 * 60, 'bedtime.chat': 90 * 60, 'sit': 20 * 60, 'late': 60 * 60, 'lateStuck': 60 * 60 })
/** Commands that return more than 0 by design. */
const SKIP: ReadonlySet<string> = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'test', '[', '[[', 'diff', 'cmp', 'false', 'which', 'type', 'where', 'whence', 'pgrep', 'pkill', 'killall', 'kill', 'cd', 'ls', 'man', 'less', 'ssh', 'claude'])

/** A line of `fail.log`, as `zsh-hook.zsh` writes it. */
export interface FailEntry { ev: 'fail' | 'ok', tty: string, cmd?: string, code?: number, t?: number }

/** Since when you work without a break. `undefined`: locked, or away. */
export function runStep(runStart: number | undefined, now: number, idle: number, locked: boolean): number | undefined {
  if (locked || idle >= BREAK_SECONDS)
    return undefined
  return runStart ?? now - idle
}

export function late(input: { minute: number, run: number, hours: number, stuck?: boolean }): 'late' | 'lateStuck' | undefined {
  if (input.hours <= 0 || input.minute >= LATE_END_MINUTE)
    return undefined
  // Stuck: half the time is enough.
  const need = input.hours * 3600 / (input.stuck ? 2 : 1)
  if (input.run < need)
    return undefined
  return input.stuck ? 'lateStuck' : 'late'
}

export function crowded(saidAt: (kind: string) => number | undefined, now: number): string | undefined {
  return Object.keys(CROWD).find((kind) => {
    const at = saidAt(kind)
    return at !== undefined && now - at < CROWD[kind]!
  })
}

export interface Fails { tty: Map<string, number[]>, asked: Map<string, number>, lastAsk?: number }
export const newFails = (): Fails => ({ tty: new Map(), asked: new Map() })

/** One line. It answers with the terminal, the number of fails, and the last exit code when it is time to ask. */
export function failStep(state: Fails, entry: FailEntry, now: number, options: { need: number, stuck?: boolean }): { tty: string, count: number, code: number } | { why: string } {
  if (entry.ev === 'ok') {
    state.tty.delete(entry.tty)
    return { why: 'fine' }
  }
  let need = options.need
  if (need <= 0)
    return { why: 'off' }
  const first = /^\S+/.exec(entry.cmd ?? '')?.[0] ?? ''
  const name = /[^/]+$/.exec(first)?.[0] ?? first
  if (SKIP.has(name))
    return { why: 'expected' }
  const code = entry.code ?? 1
  if (code === 127 || code === 130 || code === 146 || code === 148)
    return { why: 'no-command' }
  const t = entry.t ?? now
  const kept = (state.tty.get(entry.tty) ?? []).filter(at => t - at < FAIL_WINDOW)
  kept.push(t)
  state.tty.set(entry.tty, kept)
  if (options.stuck && need > 2)
    need -= 1
  if (kept.length < need)
    return { why: 'not-yet' }
  const asked = state.asked.get(entry.tty)
  if (asked !== undefined && now - asked < SAME_TTY)
    return { why: 'same-terminal' }
  if (state.lastAsk !== undefined && now - state.lastAsk < ANY_TTY)
    return { why: 'just-asked' }
  return { tty: entry.tty, count: kept.length, code }
}

/**
 * The question to the model. It is `N.failPrompt` without the name of the command: no name of a program goes
 * into it, only two numbers.
 */
export function failPrompt(info: { count: number, code: number }): string {
  return `我在命令行里跑一条命令，十分钟里连着失败了 ${info.count} 次，最后一次退出码 ${info.code}。`
    + '一般会是哪几种原因？给我一个从最可能开始的排查顺序，每步一句。我可以接着把报错贴给你。'
}

/** It was said: this terminal counts anew. */
export function failAsked(state: Fails, tty: string, now: number): void {
  state.asked.set(tty, now)
  state.lastAsk = now
  state.tty.delete(tty)
}

export function createNotice(ctx: WatchContext): Watcher {
  const fails = newFails()
  let runStart: number | undefined
  let lateTry = 0

  const stuck = (): boolean => ctx.stuck()
  const justSaid = (signal: string): boolean => {
    const kind = crowded(ctx.saidAt, ctx.time.now())
    if (kind !== undefined)
      ctx.agenda.log('notice', { kind: signal, why: `said-${kind}` })
    return kind !== undefined
  }

  const checkLate = (idle: number): void => {
    const config = ctx.config()
    const now = ctx.time.now()
    if (config.noticeLate <= 0 || idle >= 60 || ctx.locked() || now < lateTry)
      return
    const night = dayKey(now, 12)
    if (ctx.state.get('lateNight') === night)
      return
    const which = late({ minute: minuteOfDay(now), run: runStart === undefined ? 0 : now - runStart, hours: config.noticeLate, stuck: stuck() })
    if (!which)
      return
    lateTry = now + LATE_AGAIN_SECONDS
    if (justSaid(which))
      return
    const text = ctx.lines.t(`notice.${which}`, { '时间': hm(now), 'duration': duration(now - runStart!) })
    ctx.say(which, undefined, text, {
      wait: 30,
      done: (said) => {
        if (said)
          ctx.state.set('lateNight', night)
      },
    })
  }

  return {
    tick(idle) {
      runStart = runStep(runStart, ctx.time.now(), idle, ctx.locked())
      if (ctx.config().notice)
        checkLate(idle)
    },
    sense(fact) {
      if (fact.kind !== 'fail' || !ctx.config().notice)
        return
      const result = failStep(fails, fact.entry, ctx.time.now(), { need: ctx.config().noticeErrors, stuck: stuck() })
      if (!('tty' in result) || justSaid('stuck'))
        return
      const question = failPrompt(result)
      ctx.say('stuck', undefined, ctx.lines.t('notice.stuck'), {
        click: () => ctx.question(question),
        claimSeconds: CLAIM_SECONDS,
        done: (said) => {
          if (said)
            failAsked(fails, result.tty, ctx.time.now())
        },
      })
    },
  }
}

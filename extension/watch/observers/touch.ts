/**
 * What she says to a tap on her head. The port of `watch/touch.lua` and `L.touchPick`. You tapped her, so it
 * is an answer: it does not count for the lines of the hour and does not wait for the gate. A hidden or
 * quiet window shows nothing.
 */
import type { WatchContext, Watcher } from '../context'

import { dayKey, inBedWindow, minuteOfDay, parseHM } from '../lines'

export const TOUCH_LINES = ['……别闹。', '……干什么。', '……在呢。', '嗯？', '……别摸头。'] as const
/** The sentences about her own day in `lines.lua` (`L.HER_DAY`). */
export const HER_DAY = [
  '……刚才在想店门锁没锁。',
  '……还在想情人节菜单为什么卖不好。',
  '……想吃烤肉。一个人不好进去。',
  '……那个朋友又发来山顶的照片了。',
  '……今天又有人邀去酒会。没去。',
] as const
/** Taps within this long count as one row. */
export const ROW_SECONDS = 10

export interface TouchFacts {
  taps: number
  hour: number
  /** Past the bedtime, and not said tonight. */
  bedtime: boolean
  mealNag: boolean
  sitNag: boolean
  days?: number
  /** 1 to 8. */
  roll: number
  /** 1 to 100. */
  pick: number
}

export function touchPick(o: TouchFacts): string {
  if (o.taps >= 5)
    return '……再摸收费。'
  if (o.taps >= 3)
    return '……你很闲？'
  if (o.bedtime)
    return '……还不睡？'
  if (o.mealNag)
    return '……吃了没？'
  if (o.sitNag)
    return '……站起来了没？'
  if (o.hour >= 5 && o.hour < 10)
    return '……刚起，别闹。'
  if (o.roll === 1)
    return HER_DAY[(o.pick - 1) % HER_DAY.length]!
  if (o.roll === 2 && (o.days ?? 0) >= 30)
    return '……笨蛋。'
  return TOUCH_LINES[(o.pick - 1) % TOUCH_LINES.length]!
}

/** The day of today, when `first` is day 1. */
export function daysTogether(first: string | undefined, today: string): number | undefined {
  const noon = (day: string): number => new Date(`${day}T12:00:00`).getTime()
  if (first === undefined)
    return undefined
  const days = Math.round((noon(today) - noon(first)) / 86_400_000) + 1
  return Number.isFinite(days) ? days : undefined
}

export function createTouch(ctx: WatchContext): Watcher {
  let taps: number[] = []

  return {
    event(name) {
      if (name !== 'head-tap')
        return
      const now = ctx.time.now()
      taps = [...taps.filter(time => now - time < ROW_SECONDS), now]
      const night = dayKey(now, 12)
      const nag = ctx.nagged()
      const text = touchPick({
        taps: taps.length,
        hour: new Date(now * 1000).getHours(),
        bedtime: inBedWindow(minuteOfDay(now), parseHM(ctx.config().bedtime)) && ctx.state.get('touchBed') !== night,
        mealNag: nag.meal,
        sitNag: nag.sit,
        days: daysTogether(ctx.state.get('firstDay'), dayKey(now)),
        roll: 1 + Math.floor(ctx.random() * 8),
        pick: 1 + Math.floor(ctx.random() * 100),
      })
      if (text === '……还不睡？')
        ctx.state.set('touchBed', night)
      // At the 8th tap she stepped aside before. The body of the extension has no such step, as the thin shell had none.
      if (taps.length >= 8)
        taps = []
      ctx.answer('touch', text)
    },
  }
}

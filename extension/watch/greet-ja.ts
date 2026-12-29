/**
 * The Japanese of the morning greeting, as `Fc.greetJa` of `forecast.lua` builds it without weather: good
 * morning, then the time of the first event, or that there is none. The name of an event is not said.
 */
import type { Japanese } from '../voice/ja'
import type { GreetingSchedule } from './lines'

import data from '../../hammerspoon/plugins/natsume/japanese-lines.json'

interface Weather {
  goodMorning: Array<string | { periods?: string | string[], say?: string | string[] }>
  firstThing: Array<{ japanese: string }>
  noSchedule: Array<{ japanese: string }>
}
const PARTS = (data as unknown as { weather: Weather }).weather

/** `9時`, `9時半`, `9時15分`. */
export function japaneseClock(time: number): string {
  const date = new Date(time * 1000)
  const minute = date.getMinutes()
  return minute === 0 ? `${date.getHours()}時` : minute === 30 ? `${date.getHours()}時半` : `${date.getHours()}時${minute}分`
}

export function greetJapanese(japanese: Japanese, event: GreetingSchedule, now: number, hello = true): string | undefined {
  const at = new Date(now * 1000)
  const morning = hello ? japanese.pickWay(PARTS.goodMorning, '天气.goodMorning', at) : undefined
  if (event === undefined)
    return morning
  const rest = event !== 'empty'
    ? japanese.pickWay(PARTS.firstThing.map(item => item.japanese), '天气.firstThing', at)?.replaceAll('{时间}', japaneseClock(event.start))
    : japanese.pickWay(PARTS.noSchedule.map(item => item.japanese), '天气.noSchedule', at)
  const out = [morning, rest].filter(Boolean).join('')
  return out === '' ? undefined : out
}

/**
 * The focus round: it starts, she keeps you company, and when it is due she asks what you got done. The port
 * of `watch/study.lua`.
 *
 * The commands come from Hammerspoon (the launcher, the voice, the menu), and so does the card with the three
 * buttons: she asks for it, and hears which one you took. Without Hammerspoon a round that runs goes on, and
 * ends without the card. The round is kept on each change, so that the other side can go on with it.
 */
import type { StudyKept } from '../../shared/desk'
import type { WatchContext, Watcher } from '../context'

import { addFocus, FOCUS_FILE, parseFocus } from '../records'

export const DEFAULT_MINUTES = 25
export const MAX_MINUTES = 240
/** "Ten more" and "rest for five" of the card. */
export const MORE_MINUTES = 10
export const REST_MINUTES = 5
/** How long the card with the three buttons stays open. */
export const ASK_TTL = 30
/** The card, when Hammerspoon does not run: `L.STUDY_CHOICES` of `lines.lua`. */
const CARD_ITEMS = [{ id: 'rest5', label: '休息 5 分钟' }, { id: 'more10', label: '再专注 10 分钟' }, { id: 'done', label: '完成' }]
/** A round that is asked about and gets no answer in this time counts as done. */
export const ASK_WAIT = 120
/** "You rested" is dropped when it could not be said for this long. */
export const REST_KEEP = 600
/** A round that was over while nobody ran it is said this long after the start: the other side may hand one over. */
export const OVERDUE_SECONDS = 15

interface Round {
  min: number
  /** The minutes of this round that are recorded already, and the name of that record. */
  total?: number
  rec?: number
}

interface Asked {
  total: number
  rec: number
  /** You started another one, or said stop: its line is not said any more. */
  dead: boolean
  card: boolean
  cancel: () => void
}

export interface StudyWatcher extends Watcher {
  /** The round that the other side hands over. */
  adopt: (kept: StudyKept) => void
}

export function createStudy(ctx: WatchContext): StudyWatcher {
  let studying = false
  let round: Round | undefined
  let asked: Asked | undefined
  let cancelDue: (() => void) | undefined
  let cancelRest: (() => void) | undefined
  let cancelReport: (() => void) | undefined
  let restWait: { gen: number, expire: number } | undefined
  /** Which round it is: a timer or an answer of an earlier one does nothing. */
  let gen = 0

  const keep = (study: StudyKept): void => ctx.kept.set({ study })

  const flag = (on: boolean): void => {
    studying = on
    ctx.own({ studying: on })
  }

  const record = (minutes: number, rec: number): void => {
    const list = addFocus(parseFocus(ctx.cache.read(FOCUS_FILE)), ctx.time.now(), minutes, rec)
    ctx.cache.write(FOCUS_FILE, JSON.stringify(list))
  }

  const stopTimers = (): void => {
    cancelDue?.()
    cancelRest?.()
    cancelReport?.()
    cancelDue = cancelRest = cancelReport = undefined
    restWait = undefined
  }

  /** The question of this round is over. `dead`: its line is not said either. */
  const retire = (dead: boolean): void => {
    const old = asked
    if (!old)
      return
    asked = undefined
    old.cancel()
    old.dead ||= dead
    if (old.card)
      ctx.request('studyCardClose')
  }

  const finish = (why: string): void => {
    retire(false)
    keep({})
    ctx.log('study-done', why)
    // What was held during the round is caught up by the change of the state.
    flag(false)
  }

  const sayRested = (mine: number, expire: number): void => {
    restWait = undefined
    if (gen !== mine || studying || ctx.time.now() > expire)
      return
    ctx.say('studyDone', undefined, ctx.lines.t('study.rested'), {
      key: 'rest',
      expire,
      retext: () => gen !== mine || studying ? undefined : ctx.lines.t('study.rested'),
      done: (said, why) => {
        // You are up and away while you rest: it is said when you are back.
        if (!said && (why === 'away' || why === 'locked') && gen === mine && ctx.time.now() < expire)
          restWait = { gen: mine, expire }
      },
    })
  }

  const restAt = (at: number): void => {
    cancelRest?.()
    const mine = gen
    keep({ rest: at })
    cancelRest = ctx.time.after(Math.max(0, at - ctx.time.now()), () => {
      cancelRest = undefined
      if (gen !== mine || studying)
        return
      keep({})
      sayRested(mine, at + REST_KEEP)
    })
  }

  const due = (): void => {
    cancelDue = undefined
    const done = round ?? { min: 1 }
    round = undefined
    gen += 1
    const total = (done.total ?? 0) + done.min
    const rec = done.rec ?? ctx.time.now()
    record(total, rec)
    const mine: Asked = { total, rec, dead: false, card: false, cancel: () => {} }
    asked = mine
    keep({ asked: true, min: done.min, total, rec })
    ctx.log('study-due', `min=${done.min}`)
    mine.cancel = ctx.time.after(ASK_WAIT, () => {
      if (asked === mine)
        finish('no-answer')
    })
    const text = ctx.lines.t('study.done', { minutes: done.min })
    let carded = false
    ctx.say('studyDone', 'watch', text, {
      chatRecord: true,
      retext: () => mine.dead ? undefined : text,
      // Without Hammerspoon the buttons come under her own bubble.
      card: () => {
        if (ctx.connected() || asked !== mine)
          return undefined
        carded = true
        return {
          items: CARD_ITEMS,
          ttlMs: ASK_TTL * 1000,
          pick: (id) => {
            if (asked === mine)
              pick(id === 'more10' ? 'more' : id === 'rest5' ? 'rest' : 'done')
          },
        }
      },
      ...(ctx.connected() ? { click: () => ctx.request('chat'), claimSeconds: 8 } : {}),
      done: (said) => {
        if (asked !== mine)
          return
        if (said && ctx.connected()) {
          mine.card = true
          ctx.request('studyCard')
        }
        else if (said && carded) {
          // A card that goes away unanswered counts as done, as with the one of Hammerspoon.
          mine.card = true
          mine.cancel()
          mine.cancel = ctx.time.after(ASK_TTL, () => {
            if (asked === mine)
              finish('gone')
          })
        }
        else {
          finish(said ? 'no-card' : 'not-said')
        }
      },
    })
  }

  const arm = (until: number): void => {
    cancelDue?.()
    flag(true)
    cancelDue = ctx.time.after(Math.max(1, until - ctx.time.now()), due)
  }

  const begin = (wanted: number | undefined): void => {
    if (!ctx.config().focusMode)
      return
    const minutes = Math.max(1, Math.min(MAX_MINUTES, Math.floor(wanted ?? DEFAULT_MINUTES)))
    // Once more during a round: only the end moves. The minutes that are recorded stay with their record.
    const again = studying
    const current = again ? round ?? asked : undefined
    const total = current?.total
    const rec = current?.rec
    gen += 1
    retire(true)
    // The round that was over and is not said yet stays to be said: only the rest is dropped.
    cancelRest?.()
    cancelRest = undefined
    restWait = undefined
    const until = ctx.time.now() + minutes * 60
    round = { min: minutes, ...(total === undefined ? {} : { total }), ...(rec === undefined ? {} : { rec }) }
    keep({ at: until, min: minutes, ...(total === undefined ? {} : { total }), ...(rec === undefined ? {} : { rec }) })
    arm(until)
    ctx.log('study-on', again ? 'again' : `min=${minutes}`)
    // Your own command: it does not go by the gate.
    if (again)
      ctx.say('studyMore', undefined, ctx.lines.t('study.more', { minutes }), { force: true, voiced: true })
    else
      ctx.say('studyStart', 'hourglass', ctx.lines.t('study.start'), { force: true, voiced: true })
  }

  const stop = (): void => {
    if (!studying)
      return
    gen += 1
    retire(true)
    cancelDue?.()
    cancelDue = undefined
    round = undefined
    keep({})
    flag(false)
    ctx.log('study-off', 'stop')
    ctx.say('studyStop', undefined, ctx.lines.t('study.stop'), { force: true, voiced: true })
  }

  /** What you took on the card. It is heard only for the round that is asked about. */
  const pick = (choice: 'more' | 'rest' | 'done' | 'gone'): void => {
    const mine = asked
    if (!mine?.card)
      return
    mine.card = false
    if (choice === 'more') {
      retire(false)
      const until = ctx.time.now() + MORE_MINUTES * 60
      round = { min: MORE_MINUTES, total: mine.total, rec: mine.rec }
      keep({ at: until, min: MORE_MINUTES, total: mine.total, rec: mine.rec })
      arm(until)
      ctx.log('study-on', 'more')
    }
    else if (choice === 'rest') {
      finish('rest')
      restAt(ctx.time.now() + REST_MINUTES * 60)
    }
    else {
      finish(choice)
    }
  }

  /** Over while nobody ran it: said without the card. */
  const report = (kept: StudyKept): void => {
    const minutes = kept.min ?? DEFAULT_MINUTES
    const total = (kept.total ?? 0) + minutes
    record(total, kept.rec ?? ctx.time.now())
    // A new round can run already: only the copy of the old one goes.
    if (ctx.kept.get().study?.at === kept.at)
      keep({})
    ctx.say('studyDone', 'watch', ctx.lines.t('study.done', { minutes }), {
      chatRecord: true,
      ...(ctx.connected() ? { click: () => ctx.request('chat'), claimSeconds: 8 } : {}),
    })
  }

  /** Goes on with a round that was kept. */
  const restore = (kept: StudyKept, overdue: number): void => {
    if (kept.asked) {
      keep({})
    }
    else if (kept.rest !== undefined) {
      if (kept.rest > ctx.time.now())
        restAt(kept.rest)
      else
        keep({})
    }
    else if (kept.at !== undefined) {
      if (kept.at > ctx.time.now()) {
        round = { min: kept.min ?? DEFAULT_MINUTES, ...(kept.total === undefined ? {} : { total: kept.total }), ...(kept.rec === undefined ? {} : { rec: kept.rec }) }
        arm(kept.at)
      }
      else {
        cancelReport = ctx.time.after(overdue, () => {
          cancelReport = undefined
          report(kept)
        })
      }
    }
  }

  return {
    started() {
      restore(ctx.kept.get().study ?? {}, OVERDUE_SECONDS)
    },
    event(name, data) {
      if (name === 'study-begin')
        begin(data?.minutes)
      else if (name === 'study-stop')
        stop()
      else if (name === 'study-more')
        pick('more')
      else if (name === 'study-rest')
        pick('rest')
      else if (name === 'study-done')
        pick('done')
      else if (name === 'study-gone')
        pick('gone')
    },
    tick(idle) {
      const waiting = restWait
      if (waiting && !ctx.locked() && idle < 300)
        sayRested(waiting.gen, waiting.expire)
    },
    adopt(kept) {
      // The other side ran it last: what was here is old.
      gen += 1
      stopTimers()
      retire(true)
      round = undefined
      if (studying)
        flag(false)
      keep(kept)
      restore(kept, 3)
    },
    stop() {
      stopTimers()
      asked?.cancel()
    },
  }
}

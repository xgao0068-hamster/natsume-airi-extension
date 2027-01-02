/** The messages between the main layer and the watch process. */
import type { InferOutput } from 'valibot'

import { array, boolean, integer, literal, maxLength, maxValue, minValue, number, optional, picklist, pipe, strictObject, string, variant } from 'valibot'

import { defineChannel } from '../shared/codec'
import { LIMITS } from '../shared/limits'
import { cardTicket, cardTtl, choiceId, choiceListSchema } from '../shared/choices'
import { agendaEntities, beatEntries, beatPermissions, deskConfigSchema, deskEventEntries, deskEventNames, deskFactsEntries, deskFlagEntries, deskItems, deskKeepEntries, deskNags, deskQuietReasons, deskRequests, deskStateEntries, doneListSchema, musicEvents, noticeEntries, osuCues, osuScreens } from '../shared/desk'
import { drawnMenuSchema, menuIdSchema } from '../shared/desk-menu'
import { STATE_KEYS } from './state'

const version = literal(1)
const id = pipe(number(), integer(), minValue(0), maxValue(Number.MAX_SAFE_INTEGER))
const word = pipe(string(), maxLength(64))
const text = pipe(string(), maxLength(LIMITS.textChars))
const items = pipe(array(picklist(deskItems)), maxLength(deskItems.length))

export const watchInboundSchema = variant('type', [
  /** Which watchers run. It is sent once. */
  strictObject({ v: version, type: literal('desk.start'), items, beatsAllowed: optional(boolean()), epoch: optional(id) }),
  strictObject({ v: version, type: literal('desk.beats-allowed'), allowed: boolean(), epoch: id }),
  strictObject({ v: version, type: literal('desk.tick'), idle: pipe(number(), minValue(0)), locked: boolean() }),
  strictObject({ v: version, type: literal('desk.system'), event: picklist(['lock', 'unlock', 'suspend', 'resume', 'power']) }),
  /** What the main layer knows. `held`: the sender may not know yet what was taken over, so she waits. */
  strictObject({ v: version, type: literal('desk.main'), hidden: boolean(), meeting: boolean(), dnd: boolean(), game: boolean(), fullscreen: boolean(), held: boolean(), userHidden: optional(boolean()), unseen: optional(boolean()) }),
  /** What Hammerspoon knows. `connected: false` clears it. */
  strictObject({ v: version, type: literal('desk.hs'), connected: boolean(), ...deskFlagEntries }),
  strictObject({ v: version, type: literal('desk.config'), config: deskConfigSchema }),
  strictObject({ v: version, type: literal('desk.spent'), kind: word }),
  strictObject({ v: version, type: literal('desk.event'), name: picklist(deskEventNames), ...deskEventEntries }),
  /** What Hammerspoon hands over. */
  strictObject({ v: version, type: literal('desk.keep'), ...deskKeepEntries }),
  strictObject({ v: version, type: literal('desk.facts'), id, ...deskFactsEntries }),
  strictObject({ v: version, type: literal('desk.beats-check') }),
  /** Whether the beat of the sound of the Mac is wanted now: a song plays, or osu! is in front. */
  strictObject({ v: version, type: literal('desk.beats'), on: boolean() }),
  /** She speaks for this long, and what is heard then is not the song. 0: she stopped. */
  strictObject({ v: version, type: literal('desk.beats-hold'), ms: pipe(number(), integer(), minValue(0), maxValue(600_000)) }),
  /** You clicked on her after a line that asks for it. `claim` is the one of that line. */
  strictObject({ v: version, type: literal('desk.click'), claim: id }),
  /** A question that did not go into the chat box: it is copied for you to paste. */
  strictObject({ v: version, type: literal('desk.copy'), text: pipe(string(), maxLength(300)) }),
  /** The menu of the menu bar, or none: nobody can carry out a pick. */
  strictObject({ v: version, type: literal('desk.menu'), menu: optional(drawnMenuSchema) }),
  /** The displays that there are now. */
  strictObject({ v: version, type: literal('desk.screens'), ids: pipe(array(pipe(number(), integer())), maxLength(32)) }),
  /** A new subscriber: tell it everything that it keeps. */
  strictObject({ v: version, type: literal('desk.sync') }),
  /** The sender heard that these are taken over. */
  strictObject({ v: version, type: literal('desk.told'), items }),
  /** What the sender is done with. */
  strictObject({ v: version, type: literal('desk.reminded'), entries: doneListSchema }),
  /** You asked for access. */
  strictObject({ v: version, type: literal('desk.auth'), entity: picklist(agendaEntities) }),
  /** A command by voice added to the calendar, or was refused. */
  strictObject({ v: version, type: literal('desk.calendar') }),
  /** A choice of a card of a watcher was picked. */
  strictObject({ v: version, type: literal('desk.choose'), ticket: cardTicket, id: choiceId }),
])
export type WatchInbound = InferOutput<typeof watchInboundSchema>

export const watchOutboundSchema = variant('type', [
  strictObject({ v: version, type: literal('desk.heartbeat') }),
  /** The watchers that run now. */
  strictObject({ v: version, type: literal('desk.running'), items }),
  strictObject({
    v: version,
    type: literal('desk.say'),
    kind: word,
    pose: optional(word),
    text,
    japanese: optional(text),
    voiced: boolean(),
    claim: optional(id),
    claimSeconds: optional(pipe(number(), minValue(0), maxValue(60))),
    /** Its words go into the record of the chat. */
    chatRecord: optional(boolean()),
    /** The card under the bubble of this line. */
    card: optional(strictObject({ ticket: cardTicket, items: choiceListSchema, ttlMs: cardTtl })),
    /** The notification that takes the place of the line when her window cannot show it. */
    fallback: optional(strictObject(noticeEntries)),
    /** A click on the bubble goes through to what is under it: it is up over a full-screen window. */
    through: optional(boolean()),
  }),
  /** A notification in place of a line. */
  strictObject({ v: version, type: literal('desk.notify'), ...noticeEntries }),
  /** What is done with here, for the sender. */
  strictObject({ v: version, type: literal('desk.reminded'), entries: doneListSchema }),
  strictObject({ v: version, type: literal('desk.mark'), key: picklist(STATE_KEYS), value: word }),
  strictObject({ v: version, type: literal('desk.ask'), id, what: picklist(['greet', 'bed', 'back', 'osu']), freshBed: optional(boolean()), quit: optional(boolean()), wrist: optional(boolean()) }),
  /** A store of Hammerspoon that changed here. */
  strictObject({ v: version, type: literal('desk.keep'), ...deskKeepEntries }),
  strictObject({ v: version, type: literal('desk.request'), what: picklist(deskRequests) }),
  /** A question for the chat of AIRI: fixed words with numbers. It goes to the chat box only, and is not logged. */
  strictObject({ v: version, type: literal('desk.question'), text: pipe(string(), maxLength(300)) }),
  strictObject({ v: version, type: literal('desk.nag'), ...deskNags }),
  /** The meeting, do-not-disturb, or a game asks her to be quiet, or lets her be again. */
  strictObject({ v: version, type: literal('desk.quiet'), reason: picklist(deskQuietReasons), on: boolean() }),
  /** What the song does. No title, artist, or player is in it. */
  strictObject({ v: version, type: literal('desk.music'), event: picklist(musicEvents) }),
  /** The screen of osu!, and what happened. `long`: the play took long. `move`: the setting `osuMove`. */
  strictObject({ v: version, type: literal('desk.osu'), screen: picklist(osuScreens), move: boolean(), cue: optional(picklist(osuCues)), long: optional(boolean()) }),
  /** The beat that is heard now. Without `beat` there is none that is clear. */
  strictObject({ v: version, type: literal('desk.beat'), epoch: optional(id), beat: optional(strictObject(beatEntries)) }),
  /** Whether the sound is listened to, and whether it may be. */
  strictObject({ v: version, type: literal('desk.beat-state'), epoch: optional(id), listening: boolean(), permission: picklist(beatPermissions), failed: boolean() }),
  /** You picked an item of the menu bar menu. */
  strictObject({ v: version, type: literal('desk.pick'), id: menuIdSchema }),
  /** A small action without a line, by the name of a feedback of Hammerspoon. */
  strictObject({ v: version, type: literal('desk.act'), pose: word }),
  /** The states that the watchers own, after each change. */
  strictObject({ v: version, type: literal('desk.state'), ...deskStateEntries }),
  /** Short words only: the name of an event, a kind, a reason, a watcher, the name of an error. */
  strictObject({ v: version, type: literal('desk.log'), event: word, kind: optional(word), why: optional(word), watcher: optional(word), error: optional(word) }),
])
export type WatchOutbound = InferOutput<typeof watchOutboundSchema>

export const watchInboundChannel = defineChannel('watch-inbound', watchInboundSchema, LIMITS.messageBytes)
export const watchOutboundChannel = defineChannel('watch-outbound', watchOutboundSchema, LIMITS.messageBytes)

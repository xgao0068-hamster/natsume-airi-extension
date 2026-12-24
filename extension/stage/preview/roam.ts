/**
 * Her trips on the small desktop of the offline preview: the real `Roaming` with the desk as its host, and a
 * drawing of her places, of where she goes next, and of why.
 */

import type { Character, FrameOut, TripReport } from '../../body/character'
import type { Director } from '../../main/director'
import type { RoamReason } from '../../main/life/roam'
import type { Posture } from '../../main/life/roaming'
import type { Place } from '../../main/life/spots'
import type { Rect } from '../../main/ports'
import type { StageInbound } from '../../shared/messages'

import { ROAM_LABELS } from '../../main/life/roam'
import { Roaming } from '../../main/life/roaming'
import { isSpot } from '../../main/life/spots'
import { PRIORITY } from '../../main/triggers'

export interface RoamDeskOptions {
  character: () => Character | undefined
  figure: () => Rect | undefined
  posture: () => Posture
  /** The work areas of the displays, from left to right. */
  screens: readonly Rect[]
  windows: () => ReadonlyArray<{ x: number, y: number, w: number }>
  send: (message: StageInbound) => void
  director: Director
  say: (text: string) => void
}

/** Places that the preview can give her at once: two on the Dock edge and one seat on a window of the main display. */
function presets(): Place[] {
  const place = (x: number, on: Place['on'], sit: boolean): Place => ({ screen: 1, on, x, sit, puts: 3, takes: 0, back: 0, times: [1, 1, 1], at: Date.now() })
  return [place(300, 'floor', false), place(800, 'window', true), place(1390, 'window', false)]
}

export function createRoamDesk(options: RoamDeskOptions) {
  const { screens, director, say, send } = options
  let hour = 12
  let seq = 0
  /** Where the body will come down, from its last word before a jump. */
  let landing: Rect | undefined
  let roaming = make([])

  function make(places: Place[]): Roaming {
    const made = new Roaming({
      clock: {
        now: () => performance.now(),
        setTimeout: (callback, delayMs) => window.setTimeout(callback, delayMs),
        clearTimeout: handle => window.clearTimeout(handle as number),
      },
      guard: (_name, callback) => callback,
      random: Math.random,
      hour: () => hour,
      wall: () => Date.now(),
      idle: () => ({ seconds: 0, locked: false }),
      pointer: () => undefined,
      screens: () => [...screens],
      figure: options.figure,
      posture: options.posture,
      calm: () => false,
      fullscreen: () => false,
      engaged: () => director.engaged,
      attendedAt: () => director.lastAttended,
      energy: () => director.energy,
      send: (message) => {
        const character = options.character()
        if (message.type === 'body.go')
          character?.go(message)
        else if (message.type === 'body.go-stop')
          character?.stopTrip(message.id, message.sit)
        return character !== undefined
      },
      depart: () => director.depart(),
      perform: performed => void director.play(performed, PRIORITY.idle),
      look: (at) => {
        const figure = options.figure()
        if (!figure)
          return
        const clamp = (value: number): number => Math.max(-1, Math.min(1, value))
        send({ v: 1, type: 'gaze.set', x: clamp((at.x - figure.x - figure.width / 2) / 500), y: clamp((figure.y + figure.height / 4 - at.y) / 400), durationMs: 900 })
      },
      landed: () => {},
      read: async () => ({ places }),
      write: async () => {},
      log: (_event, fields) => {
        const why = ROAM_LABELS[fields.why as RoamReason] ?? ''
        const result = fields.result === 'arrived' ? '到了' : '没到：' + String(fields.result)
        say(why + '：' + result)
      },
    })
    void made.start()
    return made
  }

  function go(why: RoamReason): void {
    if (roaming.moveNow(why))
      say(`${ROAM_LABELS[why]}：出发`)
    else
      say(`${ROAM_LABELS[why]}：她不走（没有可去的位子，或现在走不了）`)
  }

  /** The height of a place on the desktop: the Dock edge, or the top edge under it. */
  function heightOf(screen: number, on: Place['on'], x: number): number {
    const area = screens[screen]!
    const floor = area.y + area.height
    if (on === 'floor')
      return floor
    return options.windows().find(win => x >= win.x && x <= win.x + win.w && win.x >= area.x && win.x < area.x + area.width)?.y ?? floor
  }

  function draw(context: CanvasRenderingContext2D, x: (value: number) => number, y: (value: number) => number): void {
    context.font = '11px sans-serif'
    for (const place of roaming.status().places) {
      const area = screens[place.screen]
      if (!area)
        continue
      const at = area.x + place.x
      const px = x(at)
      const py = y(heightOf(place.screen, place.on, at))
      context.fillStyle = isSpot(place) ? '#ffd479' : '#8b93a3'
      context.beginPath()
      context.moveTo(px, py - 8)
      context.lineTo(px + 5, py - 3)
      context.lineTo(px, py + 2)
      context.lineTo(px - 5, py - 3)
      context.fill()
      context.fillText(`${place.sit ? '坐' : '站'} ${place.puts}`, px + 7, py - 3)
    }
    const heading = roaming.heading
    const figure = options.figure()
    if (!heading || !figure)
      return
    const at = screens[heading.place.screen]!.x + heading.place.x
    const target = landing
      ? { x: landing.x + landing.width / 2, y: landing.y + landing.height }
      : { x: at, y: heightOf(heading.place.screen, heading.place.on, at) }
    context.strokeStyle = '#7ee0ff'
    context.setLineDash([4, 3])
    context.beginPath()
    context.moveTo(x(figure.x + figure.width / 2), y(figure.y + figure.height))
    context.lineTo(x(target.x), y(target.y))
    context.stroke()
    context.setLineDash([])
    context.fillStyle = '#7ee0ff'
    context.fillText(ROAM_LABELS[heading.why], x(target.x) + 7, y(target.y) - 14)
  }

  function walk(way: { by?: number, x?: number }): void {
    if (roaming.walk(way))
      say('走过去')
    else
      say('她不走（坐着、正在路上，或现在走不了）')
  }

  return {
    go,
    walk,
    draw,
    travelling: () => roaming.travelling,
    remember() {
      roaming.dispose()
      roaming = make(presets())
      say('记住了三个位子')
    },
    evening() {
      hour = 20
      go('time')
    },
    toggleStay() {
      roaming.toggleStay()
      say(roaming.staying ? '今天不再自己换地方' : '可以自己换地方了')
    },
    forget() {
      roaming.forget()
      say('位子都忘掉了')
    },
    cancel: () => roaming.cancel(),
    dragStarted: () => roaming.dragStarted(),
    released: (speed: number) => roaming.released(speed),
    inTheWay: () => roaming.inTheWay(),
    frame(frame: FrameOut) {
      seq += 1
      roaming.frame({ v: 1, type: 'body.frame', seq, ...frame })
    },
    report(report: TripReport) {
      landing = report.phase === 'crouch' || report.phase === 'walk' ? report.landing : landing
      roaming.report({ v: 1, type: 'body.trip', ...report })
      if (!roaming.travelling)
        landing = undefined
    },
  }
}

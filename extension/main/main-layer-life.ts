import type { SummonState } from './raycast-greet'
import { Accompany } from './life/accompany'
import { loadSpots, encodeSpots } from './life/spot-store'
import { Roaming } from './life/roaming'
import { logLine } from './ports'
import { RaycastGreeting } from './raycast-greet'
import { PRIORITY } from './triggers'

import type { MainLayerDeps } from './main-layer-types'
import { MainLayerPlacement } from './main-layer-placement'

/** The wiring of what she does with herself: with a song and osu!, when you call Raycast, and her trips. */
export abstract class MainLayerLife extends MainLayerPlacement {
  /** What she does with a song and with osu!. This gives it what it needs of the layer. */
  protected createAccompany(): Accompany {
    const { clock, performance } = this.deps
    /** What forbids it both with a song and in osu!. */
    const away = (): boolean => this.disposed || !this.stageReady || !this.effectiveVisible()
      || this.speech?.recording === true || this.drag.active || this.motion === 'air' || this.motion === 'held'
      || this.deps.readIdle?.().locked === true
      // The preview of the settings has her.
      || this.preview.active
    return new Accompany({
      clock,
      guard: (name, callback) => this.guard(name, callback),
      random: performance?.random ?? Math.random,
      still: () => away() || this.quiet || this.roaming?.travelling === true,
      osuStill: () => away() || this.quietBesidesGame,
      sitting: () => this.motion === 'sitting',
      inward: () => this.inward(),
      groove: state => this.postToStage({ v: 1, type: 'groove.set', ...state }),
      beatModeChanged: () => this.settings?.updateBeatStatus(),
      listenBeats: on => this.desk?.listenBeats(on),
      keepBeat: beat => this.postToStage({ v: 1, type: 'groove.beat', ...(beat ? { beat } : {}) }),
      playing: on => this.postToStage({ v: 1, type: 'stage.mode', game: on }),
      facing: degrees => this.postToStage({ v: 1, type: 'facing.set', degrees }),
      perform: (performed, inGame) => void this.director.accompany(performed, inGame),
      glance: () => {
        const place = this.cursorFromHead()
        if (place)
          this.postToStage({ v: 1, type: 'gaze.set', ...place, durationMs: 2200 })
      },
      bubble: text => this.postToStage({ v: 1, type: 'bubble.show', text }),
      hideBubble: () => this.postToStage({ v: 1, type: 'bubble.hide' }),
      goHome: () => this.supervisor?.send({ v: 1, type: 'body.home' }),
    })
  }

  protected createGreeting(store: NonNullable<MainLayerDeps['summon']>): RaycastGreeting {
    const { clock, logger, performance } = this.deps
    return new RaycastGreeting({
      clock,
      guard: (name, callback) => this.guard(name, callback),
      wall: performance?.wall ?? (() => Date.now()),
      random: performance?.random ?? Math.random,
      state: () => this.summonState(),
      attention: () => this.director.summoned(),
      perform: (performed) => {
        if (this.stageReady && this.effectiveVisible())
          void this.director.play(performed, PRIORITY.desktop, true)
      },
      say: (greeting) => {
        this.usage?.count('line.hail.said')
        return this.speech?.greet(greeting.zh, greeting.ja)
      },
      chatState: this.deps.readOfficialChatState,
      look: point => this.lookAt(point),
      store,
      notKept: () => logger.warn(logLine('summon-not-written')),
    })
  }

  private summonState(): SummonState {
    return {
      hidden: !this.stageReady || !this.effectiveVisible(),
      // osu! is a game, whether or not a watcher says so: no curtsy in it.
      game: this.inGame,
      quiet: this.quiet,
      silenced: this.speech?.silenced ?? false,
      voice: this.speech?.taken().includes('voice') === true,
      posture: this.drag.active ? 'held' : this.motion,
      turned: Math.abs(this.director.facing) > 45,
      travelling: this.roaming?.travelling ?? false,
      talking: this.speechSource !== undefined || this.speech?.speaking === true,
    }
  }

  /** Her trips. This gives them what they need of the layer. */
  protected createRoaming(store: NonNullable<MainLayerDeps['spots']>): Roaming {
    const { clock, display, logger, performance } = this.deps
    return new Roaming({
      clock,
      guard: (name, callback) => this.guard(name, callback),
      random: performance?.random ?? Math.random,
      hour: performance?.hour ?? (() => new Date().getHours()),
      wall: performance?.wall ?? (() => Date.now()),
      idle: () => this.deps.readIdle?.(),
      pointer: () => display.getCursor(),
      screens: () => [...display.getWorkAreas()].sort((a, b) => a.x - b.x || a.y - b.y),
      figure: () => this.figureOnScreen(),
      posture: () => this.drag.active ? 'held' : this.motion,
      calm: () => this.disposed || !this.stageReady || this.quiet || !this.effectiveVisible(),
      fullscreen: () => this.fullscreen,
      engaged: () => this.director.engaged,
      meeting: () => this.speech?.inMeeting === true,
      attendedAt: () => this.director.lastAttended,
      energy: () => this.director.energy,
      noWalk: () => this.accompany.soundOn,
      send: message => this.supervisor?.send(message) ?? false,
      depart: () => this.director.depart(),
      perform: performed => void this.director.play(performed, PRIORITY.idle),
      look: point => this.lookAt(point),
      landed: () => this.gate?.passUntilLeft(),
      read: () => loadSpots(store.path, this.deps.readText),
      write: file => store.writeText(store.path, encodeSpots(file)),
      log: (event, fields) => logger.info(logLine(event, fields)),
    })
  }
}

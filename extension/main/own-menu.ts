/**
 * The menu of her head in the menu bar, when the extension owns it (the item `menu-own` of `moved`). It builds
 * the items and carries out a pick, so the menu works without Hammerspoon. The watch process only draws it.
 *
 * While Hammerspoon runs, it still carries out what only it has, such as "quit".
 */
import type { Values } from '../settings/store'
import type { DeskMenu, DrawnMenu } from '../shared/desk-menu'
import type { DeskItem } from '../shared/desk'
import type { Tier } from '../settings/apply'
import type { MenuAction, MenuRow } from './menu-items'

import { tierOf } from '../settings/apply'
import { effective } from '../settings/store'
import { buildMenu, decodeEntries, menuAction } from './menu-items'

/** `S.DEFAULT_SCALE`, `S.SCALE_STEP`, and the range of a step, of `thin-shell.lua`. */
export const DEFAULT_SCALE = 1
export const SCALE_STEP = 0.25
export const MIN_STEP_SCALE = 0.5
export const MAX_STEP_SCALE = 2

export const stepScale = (scale: number, step: -1 | 0 | 1): number =>
  step === 0 ? DEFAULT_SCALE : Math.max(MIN_STEP_SCALE, Math.min(MAX_STEP_SCALE, scale + step * SCALE_STEP))

/** What "quiet" means. The menu bar, the menu of her body, and Raycast say the same; `quiet-text.test.ts` compares. */
export const QUIET_TEXT = '安静：留在原地，不出声、没反应'

/**
 * `L.TRAY` and `L.trayState`: the word and the colour of the dot, the first state that holds. `quiet` is the switch
 * that makes her quiet. An application that she does not disturb is `apps`.
 */
export const TRAY = [
  ['meeting', '开会中', 'warn'],
  ['study', '专注中', 'accent'],
  ['hidden', '藏着', 'faint'],
  ['quiet', QUIET_TEXT, 'muted'],
  ['apps', '不打扰', 'muted'],
] as const
/** The dark colours of `extension/design/tokens.json`. `own-menu.test.ts` compares the two. */
export const DOT_COLOURS = Object.freeze({ warn: '#cfae6e', accent: '#9fb8a4', faint: '#66706a', muted: '#8fa294' })

export interface MenuWorld {
  hidden: boolean
  /** The switch that makes her quiet is on. */
  quiet: boolean
  muted: boolean
  studying: boolean
  meeting: boolean
  appQuiet: boolean
}

export interface OwnMenuPorts {
  home: string
  world: () => MenuWorld
  /** Whether the extension hears you, so that "always listening" means something here. */
  listens: () => boolean
  scale: () => number
  size: (scale: number) => void
  mute: (on: boolean) => void
  hide: (on: boolean) => void
  chat: () => void
  settings: () => void
  /** Writes one setting, as the window of the settings does. */
  choose: (key: string, value: unknown) => void
  /** To the watch process. */
  tea: () => void
  study: (minutes: number | undefined) => void
  open: (args: string[]) => void
}

/** Whether the extension can carry it out, with the watchers that run now. */
function able(action: MenuAction, running: readonly DeskItem[], listens: boolean): boolean {
  if (action.do === 'tea')
    return running.includes('sitting')
  if (action.do === 'study')
    return running.includes('study')
  if (action.do === 'wake')
    return listens
  return true
}

export class OwnMenu {
  private values: Values | undefined
  private text: string | undefined

  constructor(private readonly ports: OwnMenuPorts) {}

  /** The settings, after each change. */
  settingsRead(values: Values): void {
    this.values = values
  }

  /** The words of `context-menu.json`, or none. */
  fileRead(text: string | undefined): void {
    this.text = text
  }

  /** The settings were read, so the menu can be built. */
  get ready(): boolean {
    return this.values !== undefined
  }

  /** `sender`: the menu of Hammerspoon, while it runs. */
  compose(sender: DeskMenu | undefined, running: readonly DeskItem[]): DrawnMenu | undefined {
    const values = this.values
    if (!values)
      return undefined
    const world = this.ports.world()
    const tier = tierOf(values)
    const listens = this.ports.listens()
    const items: MenuRow[] = buildMenu({
      entries: decodeEntries(this.text),
      state: { muted: world.muted, hidden: world.hidden, studying: world.studying, tier, ...(listens ? { wake: effective(values, 'listen.wake') === true } : {}) },
      runs: (command) => {
        const action = menuAction(command, this.ports.home)
        return action !== undefined && able(action, running, listens)
      },
      sender: sender?.items ?? [],
    })
    const holds = { meeting: world.meeting, study: world.studying, hidden: world.hidden, quiet: world.quiet, apps: world.appQuiet }
    const state = TRAY.find(([name]) => holds[name])
    return {
      shown: effective(values, 'desktop.menubar') !== false,
      items,
      tip: state ? `夏目 · ${state[1]}` : '夏目',
      icon: true,
      own: true,
      ...(state ? { dot: DOT_COLOURS[state[2]] } : {}),
    }
  }

  /**
   * `false`: the extension cannot do it, and Hammerspoon is told of a pick. The one entry for a command of
   * hers, from the menu and from a voice command.
   */
  run(command: string, running: readonly DeskItem[]): boolean {
    const action = menuAction(command, this.ports.home)
    if (!action || !able(action, running, this.ports.listens()))
      return false
    // A setting can be written only once the settings were read.
    if ((action.do === 'tier' || action.do === 'wake') && !this.values)
      return false
    const { ports } = this
    switch (action.do) {
      case 'size':
        // As the thin shell: a change of the size calls her out.
        ports.hide(false)
        ports.size(stepScale(ports.scale(), action.step))
        break
      case 'mute':
        ports.mute(action.on)
        break
      case 'hide':
        ports.hide(action.on)
        break
      case 'chat':
        ports.chat()
        break
      case 'settings':
        ports.settings()
        break
      case 'tea':
        ports.tea()
        break
      case 'study':
        ports.study(action.minutes)
        break
      case 'tier':
        ports.choose('desktop.mode', action.tier satisfies Tier)
        break
      case 'wake':
        ports.choose('listen.wake', action.on)
        break
      case 'open':
        ports.open(action.args)
    }
    return true
  }
}

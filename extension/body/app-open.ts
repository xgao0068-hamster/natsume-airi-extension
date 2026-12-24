/**
 * "Raycast opened an application". The port of the rule of `raycast-open.lua` (`R.new`).
 *
 * Raycast tells nobody what it opens, and its panel does not become the front application. The rule: an
 * application that starts or comes to the front while the panel of Raycast is on the screen, or right after
 * it left, was opened by Raycast. Here a change of the window list says that the panel came or left, in
 * the place of the accessibility notifications of the Lua rule.
 *
 * The name of an application goes to `opened` and nowhere else.
 */

export const RAYCAST = 'com.raycast.macos'
/** The applications that are never told. */
export const SKIPPED: readonly string[] = [RAYCAST, 'org.hammerspoon.Hammerspoon', 'ai.moeru.airi']
/** Seconds after the panel left. */
export const RECENT = 1.5
/** Seconds in which one application is told one time. */
export const DEDUPE = 2
/** Seconds: a slow start that began right after the panel may come to the front this late. */
export const ARM = 15
/** Seconds that an event waits for the close of the panel. */
export const LATE = 0.3
/** Seconds: a floating window that stays longer is not the search panel. */
export const MAX_OPEN = 120

export interface AppEvent {
  kind: 'launching' | 'launched' | 'activated'
  bundle: string
  name: string
}

export interface AppOpenDeps {
  /** Seconds. */
  now: () => number
  /** Whether the panel of Raycast is on the screen. */
  onScreen: () => boolean
  /** The bundle of the front application. */
  front: () => string | undefined
  after: (seconds: number, callback: () => void) => void
  opened: (name: string) => void
}

/** A window of Raycast that floats above the normal windows and is big enough is its search panel. */
export function panelWindow<Row extends { pid: number, layer: number, w: number, h: number }>(windows: ReadonlyArray<Row> | undefined, raycast: number | undefined): Row | undefined {
  if (!raycast)
    return undefined
  return windows?.find(window => window.pid === raycast && window.layer > 0 && window.w >= 300 && window.h >= 40)
}

export function panelOnScreen(windows: ReadonlyArray<{ pid: number, layer: number, w: number, h: number }> | undefined, raycast: number | undefined): boolean {
  return panelWindow(windows, raycast) !== undefined
}

export function createAppOpenRule(deps: AppOpenDeps) {
  let open = false
  let used = false
  let openedAt = 0
  let openFront: string | undefined
  let closedAt: number | undefined
  const armed = new Map<string, number>()
  const told = new Map<string, number>()

  /** Only a change of the window list says that the panel closed just now. */
  function look(fromChange: boolean): boolean {
    const shown = deps.onScreen()
    if (shown && !open) {
      open = true
      used = false
      openedAt = deps.now()
      openFront = deps.front()
      closedAt = undefined
    }
    else if (!shown && open && fromChange) {
      open = false
      if (!used)
        closedAt = deps.now()
    }
    return shown
  }

  function recent(): boolean {
    if (look(false))
      return !used && deps.now() - openedAt <= MAX_OPEN
    return closedAt !== undefined && deps.now() - closedAt <= RECENT
  }

  /** One close of the panel stands for one application. */
  function consume(): void {
    closedAt = undefined
    used = true
  }

  function tell(bundle: string, name: string): void {
    consume()
    armed.delete(bundle)
    const now = deps.now()
    const before = told.get(bundle)
    if (before !== undefined && now - before < DEDUPE)
      return
    told.set(bundle, now)
    deps.opened(name)
  }

  return {
    /** The window list changed. */
    changed: (): void => void look(true),
    app({ kind, bundle, name }: AppEvent): void {
      if (!bundle || !name || SKIPPED.includes(bundle))
        return
      if (kind !== 'activated') {
        if (recent()) {
          armed.set(bundle, deps.now())
          consume()
        }
        return
      }
      const decide = (late: boolean): void => {
        const since = armed.get(bundle)
        if (since !== undefined && deps.now() - since <= ARM) {
          tell(bundle, name)
          return
        }
        if (recent()) {
          // Esc: the application that was in front when the panel came is not one that Raycast opened.
          if (bundle !== openFront)
            tell(bundle, name)
          return
        }
        // The panel was seen, is gone, and the change of the window list may be on the way.
        if (open && !used && !deps.onScreen()) {
          if (!late) {
            deps.after(LATE, () => decide(true))
            return
          }
          open = false
        }
      }
      decide(false)
    },
    /** Raycast quit or started again: forget its panel. */
    reset(): void {
      open = false
      used = false
      openFront = undefined
      closedAt = undefined
    },
  }
}

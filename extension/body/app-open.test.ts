/** The cases of `hammerspoon/plugins/natsume/raycast-open_spec.lua`, and the watch that feeds the rule. */
import type { AppEvent } from './app-open'
import type { HelperProcess } from './app-watch'

import { Buffer } from 'node:buffer'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAppOpenRule, MAX_OPEN, panelOnScreen, RAYCAST } from './app-open'
import { startAppWatch } from './app-watch'

const SAFARI = { bundle: 'com.apple.Safari', name: 'Safari' }
const NOTES = { bundle: 'com.apple.Notes', name: 'Notes' }

function world() {
  let time = 100
  let panel = false
  const told: string[] = []
  let timers: Array<{ at: number, run: () => void }> = []
  const rule = createAppOpenRule({
    now: () => time,
    onScreen: () => panel,
    front: () => 'com.apple.finder',
    after: (seconds, run) => void timers.push({ at: time + seconds, run }),
    opened: name => told.push(name),
  })
  return {
    rule,
    told,
    pass(seconds: number) {
      const until = time + seconds
      for (;;) {
        const next = timers.filter(timer => timer.at <= until).sort((a, b) => a.at - b.at)[0]
        if (!next)
          break
        timers = timers.filter(timer => timer !== next)
        time = next.at
        next.run()
      }
      time = until
    },
    show() {
      panel = true
      rule.changed()
    },
    close() {
      panel = false
      rule.changed()
    },
    /** The panel is gone, and the window list does not say so yet. */
    vanish: () => (panel = false),
    send: (app: typeof SAFARI, kind: AppEvent['kind'] = 'activated') => rule.app({ kind, ...app }),
  }
}

describe('Raycast opened it', () => {
  it('tells one time after the panel closed', () => {
    const w = world()
    w.show()
    w.close()
    w.pass(0.4)
    w.send(SAFARI)
    expect(w.told).toEqual(['Safari'])
  })

  it('tells once for one panel, also when the activation comes while it is on the screen', () => {
    const w = world()
    w.show()
    w.send(SAFARI)
    w.close()
    w.send(NOTES)
    expect(w.told).toEqual(['Safari'])
  })

  it('waits for the close that comes after the activation', () => {
    const w = world()
    w.show()
    w.pass(1)
    w.vanish()
    w.send(SAFARI)
    expect(w.told).toEqual([])
    w.rule.changed()
    w.pass(0.5)
    expect(w.told).toEqual(['Safari'])
  })

  it('tells a slow start that began right after the panel', () => {
    const w = world()
    w.show()
    w.close()
    w.send(SAFARI, 'launching')
    w.pass(6)
    w.send(SAFARI)
    expect(w.told).toEqual(['Safari'])
  })
})

describe('Raycast did not open it', () => {
  it('says nothing without a panel, or long after it', () => {
    const w = world()
    w.send(SAFARI)
    w.show()
    w.close()
    w.pass(5)
    w.send(SAFARI)
    w.pass(1)
    expect(w.told).toEqual([])
  })

  it('stays silent after Esc with no news of the close', () => {
    const w = world()
    w.show()
    w.pass(1)
    w.vanish()
    w.pass(60)
    w.send(SAFARI)
    w.pass(1)
    w.send(NOTES)
    w.pass(1)
    expect(w.told).toEqual([])
  })

  it('says nothing when Esc brings the application back that was in front', () => {
    const w = world()
    w.show()
    w.close()
    w.send({ bundle: 'com.apple.finder', name: 'Finder' })
    expect(w.told).toEqual([])
  })

  it('never tells Raycast, Hammerspoon, or AIRI', () => {
    const w = world()
    for (const bundle of [RAYCAST, 'org.hammerspoon.Hammerspoon', 'ai.moeru.airi']) {
      w.show()
      w.close()
      w.send({ bundle, name: 'x' })
    }
    expect(w.told).toEqual([])
  })

  it('does not take a window that floats for a long time for the panel', () => {
    const w = world()
    w.show()
    w.pass(MAX_OPEN + 1)
    w.send(SAFARI)
    w.pass(1)
    expect(w.told).toEqual([])
  })

  it('tells one application one time in 2 seconds', () => {
    const w = world()
    const open = () => {
      w.show()
      w.close()
      w.send(SAFARI)
    }
    open()
    w.pass(1)
    open()
    expect(w.told).toEqual(['Safari'])
    w.pass(2)
    open()
    expect(w.told).toEqual(['Safari', 'Safari'])
  })
})

describe('the panel in the window list', () => {
  it('is a big window of Raycast above the normal ones', () => {
    const window = { pid: 11, layer: 8, w: 750, h: 475 }
    expect(panelOnScreen([window], 11)).toBe(true)
    expect(panelOnScreen([{ ...window, layer: 0 }], 11)).toBe(false)
    expect(panelOnScreen([{ ...window, w: 299 }], 11)).toBe(false)
    expect(panelOnScreen([{ ...window, h: 39 }], 11)).toBe(false)
    expect(panelOnScreen([window], 12)).toBe(false)
    expect(panelOnScreen(undefined, 11)).toBe(false)
  })
})

describe('the watch', () => {
  afterEach(() => vi.useRealTimers())

  function watch() {
    vi.useFakeTimers()
    const helpers: Array<{ data: (chunk: Buffer) => void, close: () => void, killed: boolean }> = []
    const told: string[] = []
    const running: boolean[] = []
    const observing: Array<boolean | undefined> = []
    const appeared: Array<{ x: number, w: number }> = []
    let looks = 0
    let time = 0
    const apps = startAppWatch({
      executable: '/home/user/natsume-windows',
      opened: name => told.push(name),
      running: (on, observes) => {
        running.push(on)
        observing.push(observes)
      },
      appeared: ({ x, w }) => appeared.push({ x, w }),
      lookNow: () => (looks += 1),
      now: () => time,
      spawn: (): HelperProcess => {
        const helper = { data: (_: Buffer) => {}, close: () => {}, killed: false }
        helpers.push(helper)
        return { onData: callback => (helper.data = callback), onClose: callback => (helper.close = callback), kill: () => (helper.killed = true) }
      },
    })
    const event = (value: object) => helpers.at(-1)!.data(Buffer.from(`${JSON.stringify(value)}\n`))
    const panel = (on: boolean) => apps.onSnapshot(on ? [{ id: 1, pid: 11, layer: 8, x: 0, y: 0, w: 750, h: 475 }] : [])
    return { apps, helpers, told, running, observing, appeared, looks: () => looks, event, panel, pass: (seconds: number) => (time += seconds) }
  }

  it('joins the events of the helper with the window list', () => {
    const w = watch()
    w.event({ kind: 'ready', bundle: 'com.apple.finder', raycast: 11 })
    expect(w.running).toEqual([true])
    w.panel(true)
    w.panel(false)
    w.event({ kind: 'activated', ...SAFARI, raycast: 11 })
    expect(w.told).toEqual(['Safari'])
  })

  it('tells one time that the panel came, and nothing when it stays or closes (PRO-1262)', () => {
    const w = watch()
    w.panel(false)
    w.event({ kind: 'ready', raycast: 11 })
    w.panel(true)
    w.panel(true)
    expect(w.appeared).toEqual([{ x: 0, w: 750 }])
    w.panel(false)
    expect(w.appeared).toHaveLength(1)
    w.panel(true)
    expect(w.appeared).toHaveLength(2)
  })

  it('does not take a panel that was there when the watch began for a call', () => {
    const w = watch()
    w.panel(true)
    w.event({ kind: 'ready', raycast: 11 })
    w.panel(true)
    expect(w.appeared).toEqual([])
    w.panel(false)
    w.panel(true)
    expect(w.appeared).toHaveLength(1)
  })

  it('asks for the window list at once, and once more, when the system tells of a window of Raycast', () => {
    const w = watch()
    w.panel(false)
    w.event({ kind: 'ready', raycast: 11, observing: true })
    w.event({ kind: 'window', raycast: 11 })
    expect(w.looks()).toBe(1)
    vi.advanceTimersByTime(60)
    expect(w.looks()).toBe(2)
    // While the panel is up, the changes of its own focus ask for nothing.
    w.panel(true)
    w.event({ kind: 'window', raycast: 11 })
    expect(w.looks()).toBe(2)
  })

  it('tells whether the system says when a window comes, also when that changes later', () => {
    const w = watch()
    w.event({ kind: 'ready', raycast: 0, observing: false })
    w.event({ kind: 'launched', raycast: 11, observing: true })
    w.event({ kind: 'activated', raycast: 11, observing: true })
    expect(w.observing).toEqual([false, true])
  })

  it('remembers the application that was in front, for Esc', () => {
    const w = watch()
    w.event({ kind: 'ready', bundle: 'com.apple.finder', raycast: 11 })
    w.event({ kind: 'activated', ...NOTES, raycast: 11 })
    w.panel(true)
    w.panel(false)
    w.event({ kind: 'activated', ...NOTES, raycast: 11 })
    expect(w.told).toEqual([])
  })

  it('reports that it does not run, starts the helper again, and gives up after 5 failures', () => {
    const w = watch()
    for (let i = 0; i < 6; i += 1) {
      w.helpers.at(-1)!.close()
      vi.advanceTimersByTime(1000)
    }
    expect(w.helpers).toHaveLength(5)
    expect(w.running.every(on => !on)).toBe(true)
  })

  it('kills the helper when it stops', () => {
    const w = watch()
    w.apps.stop()
    expect(w.helpers[0]!.killed).toBe(true)
  })
})

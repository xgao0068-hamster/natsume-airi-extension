/** A rig for the watchers of the helper: its answers come in a later turn, so each second is waited for. */
import type { RigOptions } from './test-support'

import { at, rig } from './test-support'

export const flush = (): Promise<void> => new Promise(resolve => setImmediate(resolve))

/** A reminder of the helper, due at 10:01. The rig starts at 10:00. */
export const todo = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({ id: 'A', title: '交报告', due: at(10, 1), ...extra })

export async function agendaRig(options: RigOptions & { told?: boolean } = {}) {
  const r = rig({ items: ['reminders', 'calendar'], ...options })
  await flush()
  const pass = async (seconds: number, idle = 5): Promise<void> => {
    for (let i = 0; i < seconds; i += 1) {
      r.idle(idle)
      r.time.advance(1)
      await flush()
    }
  }
  if (options.told !== false)
    r.handle({ v: 1, type: 'desk.told', items: options.items ?? ['reminders', 'calendar'] })
  // The first reads, and the short wait after the sender heard.
  await pass(5)
  return Object.assign(r, {
    step: pass,
    /** Jumps over a time without a tick, as a Mac that sleeps. */
    async sleep(seconds: number): Promise<void> {
      r.time.advance(seconds)
      await pass(1)
    },
    card: () => r.said().at(-1)?.card,
    ids: () => r.said().at(-1)?.card?.items.map(item => item.id).join(','),
    async pick(id: string): Promise<void> {
      r.handle({ v: 1, type: 'desk.choose', ticket: r.said().at(-1)!.card!.ticket, id })
      await flush()
    },
    /** The commands of the helper that changed something. */
    writes: () => r.agenda.calls.filter(([command]) => command === 'complete'),
    logs: () => JSON.stringify(r.of('desk.log')),
  })
}

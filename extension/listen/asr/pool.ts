/**
 * Keeps the engines inside a memory budget: an engine that is idle for a time is unloaded, and before one
 * loads over the budget, the least recently used idle one is unloaded. No polling: one timer per engine.
 */
import type { Scheduler } from '../../watch/say'
import type { Engine } from './types'

import { ENGINE_BUDGET_MIB, ENGINE_IDLE_SECONDS } from './config'

export interface PoolOptions {
  time: Scheduler
  idleSeconds?: number
  budgetMib?: number
  log?: (event: string, fields: Record<string, unknown>) => void
}

interface Entry {
  engine: Engine
  busy: number
  used: number
  stop?: () => void
}

export interface EnginePool {
  /** Loads an engine ahead of its use: at the key press or the wake word. A failure is not thrown. */
  warm: (engine: Engine) => Promise<boolean>
  /** Runs work with an engine. It is not unloaded while the work runs. */
  use: <T>(engine: Engine, work: () => Promise<T>) => Promise<T>
  unloadAll: () => void
}

export function createPool({ time, idleSeconds = ENGINE_IDLE_SECONDS, budgetMib = ENGINE_BUDGET_MIB, log }: PoolOptions): EnginePool {
  const entries = new Map<Engine, Entry>()
  let order = 0

  function entryOf(engine: Engine): Entry {
    const found = entries.get(engine)
    if (found)
      return found
    const entry: Entry = { engine, busy: 0, used: 0 }
    entries.set(engine, entry)
    return entry
  }

  function unload(entry: Entry, why: 'idle' | 'budget' | 'all'): void {
    entry.stop?.()
    entry.stop = undefined
    if (!entry.engine.loaded)
      return
    entry.engine.unload()
    log?.('engine.unloaded', { engine: entry.engine.id, why })
  }

  function makeRoom(wanted: Entry): void {
    if (wanted.engine.loaded)
      return
    const others = [...entries.values()].filter(entry => entry !== wanted && entry.engine.loaded)
    let held = others.reduce((sum, entry) => sum + entry.engine.mib, wanted.engine.mib)
    for (const entry of others.filter(item => item.busy === 0).sort((a, b) => a.used - b.used)) {
      if (held <= budgetMib)
        break
      held -= entry.engine.mib
      unload(entry, 'budget')
    }
  }

  function rest(entry: Entry): void {
    entry.used = ++order
    entry.stop?.()
    entry.stop = time.after(idleSeconds, () => unload(entry, 'idle'))
  }

  return {
    warm(engine) {
      const entry = entryOf(engine)
      makeRoom(entry)
      const loaded = engine.warm().then(() => true, () => false)
      if (entry.busy === 0)
        rest(entry)
      return loaded
    },
    async use(engine, work) {
      const entry = entryOf(engine)
      makeRoom(entry)
      entry.stop?.()
      entry.stop = undefined
      entry.busy++
      try {
        return await work()
      }
      finally {
        entry.busy--
        if (entry.busy === 0)
          rest(entry)
      }
    },
    unloadAll() {
      for (const entry of entries.values())
        unload(entry, 'all')
    },
  }
}

/**
 * Claude Code waits for you, or ended a turn. The port of `watch/claude.lua`. A click on her within some
 * seconds after the line brings that application to the front. The name of a project is not logged.
 */
import type { ClaudeDone, ClaudeEntry } from '../lines'
import type { WatchContext, Watcher } from '../context'

import { claudeStep, newClaude } from '../lines'
import { bundleOf, inFront, isBundle } from './terminal'

/** The first turn that ends waits this long for others, each further one this long. */
export const CLAUDE_BATCH_SECONDS = 10
export const CLAUDE_MORE_SECONDS = 3

export function createClaude(ctx: WatchContext): Watcher {
  let front = ''
  const state = newClaude()
  let batch: ClaudeDone[] = []
  let cancel: (() => void) | undefined

  const back = (app: string) => (): void => {
    const bundle = bundleOf(app)
    if (isBundle(bundle))
      ctx.open(['-b', bundle])
  }

  const flush = (): void => {
    cancel = undefined
    const list = batch
    batch = []
    if (list.length > 0)
      ctx.say('claudeDone', 'giggle', ctx.lines.claudeDoneMany(list), { click: back(list.at(-1)!.app) })
  }

  const handle = (entry: ClaudeEntry): void => {
    const config = ctx.config()
    const step = claudeStep(state, entry, {
      now: ctx.time.now(),
      front: inFront(front, entry.app),
      wait: config.claudeWait,
      minSeconds: config.claudeSeconds,
    })
    if (step.kind === 'none') {
      if (entry.ev !== 'start')
        ctx.log('claude-skip', step.why)
      return
    }
    if (step.kind === 'wait') {
      ctx.say('claudeWait', 'akimbo', ctx.lines.claudeWait(step.project), { click: back(step.app) })
      return
    }
    batch.push(step)
    cancel?.()
    cancel = ctx.time.after(batch.length === 1 ? CLAUDE_BATCH_SECONDS : CLAUDE_MORE_SECONDS, flush)
  }

  return {
    sense(fact) {
      if (fact.kind === 'front')
        front = fact.bundle ?? ''
      else if (fact.kind === 'claude')
        handle(fact.entry)
    },
    stop() {
      cancel?.()
    },
  }
}

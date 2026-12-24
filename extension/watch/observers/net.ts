/**
 * The network went away, or is back. The port of the network part of `watch/net.lua`: after a change it
 * waits 5 seconds and asks a light page, so a short drop does not count. It reads no name of a network.
 * The headphones and the screens of that file stay with Hammerspoon.
 */
import type { WatchContext, Watcher } from '../context'

export const POLL_SECONDS = 5
export const SETTLE_SECONDS = 5

export function createNet(ctx: WatchContext): Watcher {
  let online = ctx.online()
  let saidDown = false
  let settle: (() => void) | undefined
  let poll: (() => void) | undefined
  let stopped = false

  const check = (): void => {
    settle = undefined
    // No request is made during a game. It is looked at again after it.
    if (!ctx.config().net || ctx.flags().game)
      return
    void ctx.probe().then((up) => {
      if (stopped)
        return
      if (!up && !saidDown) {
        saidDown = true
        ctx.say('net', ctx.actRecent('netDown') ? 'netDown' : undefined, ctx.lines.net(false))
      }
      else if (up && saidDown) {
        saidDown = false
        ctx.say('net', ctx.actRecent('netUp') ? 'netUp' : undefined, ctx.lines.net(true))
      }
    })
  }

  const changed = (): void => {
    settle?.()
    settle = ctx.time.after(SETTLE_SECONDS, check)
  }

  const look = (): void => {
    const now = ctx.online()
    if (now !== online) {
      online = now
      changed()
    }
    poll = ctx.time.after(POLL_SECONDS, look)
  }
  poll = ctx.time.after(POLL_SECONDS, look)

  return {
    gameEnded: changed,
    stop() {
      stopped = true
      settle?.()
      poll?.()
    },
  }
}

/**
 * A game in front: she says nothing, stays on the Dock, and keeps her lines for later. The port of
 * `watch/game.lua` and of `G.isGame`. The catch-up after the game is in `say.ts`.
 */
import type { WatchContext, Watcher } from '../context'

/** osu!, and any application that says in its `Info.plist` that it is a game. */
const GAMES: ReadonlySet<string> = new Set(['sh.ppy.osu.lazer', 'sh.ppy.osu'])

export const isGame = (bundle: string | undefined, category: string | undefined): boolean =>
  (bundle !== undefined && GAMES.has(bundle)) || (category?.includes('games') ?? false)

export function createGame(ctx: WatchContext): Watcher {
  let on = false
  return {
    sense(fact) {
      if (fact.kind !== 'front' || isGame(fact.bundle, fact.category) === on)
        return
      on = !on
      ctx.own({ game: on })
      ctx.quiet('game', on)
    },
  }
}

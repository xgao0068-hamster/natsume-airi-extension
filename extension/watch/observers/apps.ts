/**
 * How she keeps company with the application in front: `quiet` holds her lines for later, `more` allows two
 * more in an hour. The port of `watch/apps.lua`. The bundle identifier is only compared, never logged.
 */
import type { WatchContext, Watcher } from '../context'

export function createApps(ctx: WatchContext): Watcher {
  let bundle: string | undefined
  const update = (): void => {
    const { perApp, appModes } = ctx.config()
    const mode = perApp && bundle !== undefined && Object.hasOwn(appModes, bundle) ? appModes[bundle] : undefined
    ctx.own({ appQuiet: mode === 'quiet', appMore: mode === 'more' })
  }
  return {
    sense(fact) {
      if (fact.kind !== 'front')
        return
      bundle = fact.bundle
      update()
    },
    configured: update,
  }
}

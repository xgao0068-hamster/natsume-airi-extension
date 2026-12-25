/**
 * WeChat in front: she does not look, and says nothing of her own. The port of what `watch/wechat.lua` still
 * does. It reads which application is in front and whether the microphone is in use, nothing of WeChat.
 *
 * The count of unread messages is not ported: `watch/wechat.lua` has it off (`W.READ = false`), since the
 * badge of WeChat cannot be read.
 */
import type { WatchContext, Watcher } from '../context'

export const WECHAT = 'com.tencent.xinWeChat'

export function createWechat(ctx: WatchContext): Watcher {
  let front = false
  let mic = false
  let own = false

  const look = (): void => {
    const config = ctx.config()
    const on = (name: boolean): boolean => config.wechat && name
    // What you record yourself (a talk key, the wake word) is no call.
    ctx.own({ wechat: (on(config.wechatQuiet) && front) || (on(config.wechatCall) && front && mic && !own) })
  }

  return {
    sense(fact) {
      if (fact.kind === 'front')
        front = fact.bundle === WECHAT
      else if (fact.kind === 'meeting')
        mic = fact.mic
      else
        return
      look()
    },
    mic(self) {
      own = self
      look()
    },
    configured: look,
    chatting: () => front && ctx.config().wechat && ctx.config().wechatNight,
  }
}

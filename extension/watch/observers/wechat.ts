/**
 * WeChat in front: she does not look, and says nothing of her own. The port of what `watch/wechat.lua` still
 * does. It reads which application is in front and whether WeChat uses the microphone, nothing of WeChat.
 *
 * The count of unread messages is not ported: `watch/wechat.lua` has it off (`W.READ = false`), since the
 * badge of WeChat cannot be read.
 */
import type { WatchContext, Watcher } from '../context'

export const WECHAT = 'com.tencent.xinWeChat'

export function createWechat(ctx: WatchContext): Watcher {
  let front = false
  /** WeChat itself uses the microphone: a call. */
  let call = false

  const look = (): void => {
    const config = ctx.config()
    const on = (name: boolean): boolean => config.wechat && name
    ctx.own({ wechat: (on(config.wechatQuiet) && front) || (on(config.wechatCall) && call) })
  }

  return {
    sense(fact) {
      if (fact.kind === 'front')
        front = fact.bundle === WECHAT
      else if (fact.kind === 'audio')
        call = fact.input.includes(WECHAT)
      else
        return
      look()
    },
    configured: look,
    chatting: () => front && ctx.config().wechat && ctx.config().wechatNight,
  }
}

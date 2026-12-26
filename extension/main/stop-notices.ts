/** What the system notification says when she, or a part of her, stopped by itself. */
import type { Notice } from '../shared/desk'

export const STOPPED_NOTICE: Readonly<Notice> = Object.freeze({
  title: '夏目停下了',
  body: '在 Raycast 里运行「显示夏目」叫她回来；没装 Raycast 扩展就退出 AIRI 再打开。',
})

/** The same when the socket for `show` could not be opened. */
export const STOPPED_NO_WAKE_NOTICE: Readonly<Notice> = Object.freeze({
  title: '夏目停下了',
  body: '退出 AIRI 再打开，她就回来了。',
})

/** One process of hers stopped for good. She stays. */
export const PART_STOPPED_NOTICES = Object.freeze({
  voice: Object.freeze({ title: '夏目不出声了', body: '说话停了，靠说话的桌面提醒和听你说话也跟着停；退出 AIRI 再打开可以恢复。' }),
  listen: Object.freeze({ title: '夏目听不见了', body: '听你说话停了（语音唤醒和听写）；退出 AIRI 再打开可以恢复。' }),
  desk: Object.freeze({ title: '夏目不看桌面了', body: '看桌面停了，会议和专注时的避让、久坐和日程这类提醒也跟着停；退出 AIRI 再打开可以恢复。' }),
}) satisfies Readonly<Record<string, Notice>>

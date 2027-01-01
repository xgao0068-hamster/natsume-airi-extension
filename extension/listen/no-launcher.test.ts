/** There is no launcher. Media goes to MediaRemote, what has no way is said so, and no model is asked for it. */
import { describe, expect, it } from 'vitest'

import { createRig } from './test-support'

const VOCABULARY = JSON.stringify({ '应用': { Safari: [] }, '快捷指令': [{ '说': '打开课表', '做': { '启动器': '课表' } }] })
const CANNOT = ['react failure 这个我做不了。', 'tip 这个我做不了。']
const rig = createRig(VOCABULARY)

describe('the commands that cannot be done', () => {
  it('all get the same answer, and DeepSeek is not asked', async () => {
    rig.picked = { picked: { name: 'open_app', args: { app: 'asked-the-model' } } }
    for (const text of ['搜索 天气', 'search for lua patterns', '关掉 微信', 'quit Google Chrome', '今天天气怎么样', '要带伞吗', '置顶', '夏目，退出夏目']) {
      rig.calls.length = 0
      await rig.hearer.handle(text, rig.hearer.begin())
      expect(rig.calls, text).toEqual(CANNOT)
    }
    expect(rig.logs.map(entry => entry.event)).not.toContain('deepseek.picked')
  })

  it('a shortcut that opens the launcher', () => {
    rig.calls.length = 0
    rig.run({ type: 'shortcut', shortcut: { say: '打开课表', do: { launcher: '课表' } } })
    expect(rig.calls).toEqual(CANNOT)
  })

  it('a sentence that no rule knows, without DeepSeek', async () => {
    rig.config.useDeepseek = false
    rig.calls.length = 0
    await rig.hearer.handle('嗯嗯那个什么东西', rig.hearer.begin())
    rig.config.useDeepseek = true
    expect(rig.calls).toEqual(['heard 「嗯嗯那个什么东西」', ...CANNOT])
  })
})

describe('play, pause, next, and previous', () => {
  it('are sent, and she reacts as for a success', () => {
    for (const [text, command] of [['播放', 'play'], ['暂停', 'pause'], ['下一首', 'next'], ['上一首', 'prev']] as const) {
      expect(rig.judge(text).kind, text).toBe('do')
      expect(rig.does(text), text).toEqual([`media ${command}`, 'react success 好了。'])
    }
  })

  it('say it when nothing plays, when the state cannot be read, and when the send fails', () => {
    rig.mediaOutcome = 'idle'
    expect(rig.does('暂停')).toEqual(['media pause', 'react failure 没有在放的。'])
    rig.mediaOutcome = 'unknown'
    expect(rig.does('暂停')).toEqual(['media pause', 'react failure 这个我做不了。', 'tip 读不到现在在放什么，没有动它'])
    rig.mediaOutcome = 'failed'
    expect(rig.does('下一首')).toEqual(['media next', 'react failure 没做成。'])
    rig.mediaOutcome = 'done'
  })
})

describe('the commands that take another way', () => {
  it('reload Hammerspoon', () => {
    expect(rig.judge('重载一下')).toMatchObject({ kind: 'do', label: '重载 Hammerspoon' })
    expect(rig.does('重载一下')).toEqual(['reload'])
  })

  it('open an application by its name through the system', () => {
    expect(rig.does('打开 Safari')).toEqual(['open Safari', 'react success 好了。'])
    const missing = rig.does('打开 没有这个应用')
    expect(missing).toEqual(['open 没有这个应用', 'react failure 没找到这个应用。', 'tip 没找到「没有这个应用」'])
  })
})

describe('the commands that never needed it', () => {
  it('commands of hers are the same', () => {
    expect(rig.does('变大')).toEqual(['command bigger'])
  })
})

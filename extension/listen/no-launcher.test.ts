/** The cases of `listen_no_launcher_spec.lua`: a command that needs the launcher says so, or takes another way. */
import { describe, expect, it } from 'vitest'

import { createRig } from './test-support'

const VOCABULARY = JSON.stringify({ '应用': { Safari: [] }, '快捷指令': [{ '说': '打开课表', '做': { '启动器': '课表' } }] })
const OFF = 'react failure 启动器关着，这个我做不了，请用 Raycast。'
const rig = createRig(VOCABULARY)

function refuses(text: string): void {
  expect(rig.judge(text).kind, text).toBe('now')
  expect(rig.does(text), text).toEqual([OFF, 'tip 启动器关着，这个我做不了，请用 Raycast。'])
}

describe('the commands that need the launcher say so', () => {
  it('search, with a word, without one, and in English', () => {
    for (const text of ['搜索 天气', '搜一下天气', '搜索', 'search for lua patterns'])
      refuses(text)
  })

  it('close or quit an application', () => {
    refuses('关掉 微信')
    refuses('quit Google Chrome')
  })

  it('play, pause, and next', () => {
    for (const text of ['播放', '暂停', '下一首', '上一首']) {
      expect(rig.judge(text).kind, text).toBe('do')
      expect(rig.does(text), text).toEqual([OFF, 'tip 启动器关着'])
    }
  })

  it('a shortcut that opens the launcher', () => {
    rig.calls.length = 0
    rig.run({ type: 'shortcut', shortcut: { say: '打开课表', do: { launcher: '课表' } } })
    expect(rig.calls).toEqual([OFF, 'tip 启动器关着，这个我做不了，请用 Raycast。'])
  })

  it('a sentence that only the launcher could show', async () => {
    rig.config.useDeepseek = false
    rig.calls.length = 0
    await rig.hearer.handle('嗯嗯那个什么东西', rig.hearer.begin())
    rig.config.useDeepseek = true
    expect(rig.calls).toEqual(['heard 「嗯嗯那个什么东西」', 'react failure 启动器关着，这句我没法照做。', 'tip 启动器关着：这句要在 Raycast 里做'])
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

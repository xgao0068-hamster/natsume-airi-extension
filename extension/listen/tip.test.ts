import type { Tip } from './hear'
import type { TipCommand } from './tip'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { DEFAULT_TALK_CONFIG } from './talk-config'
import { tipTheme } from './theme'
import { TalkingTip } from './tip'

function setup(liveTip = true) {
  const time = new FakeTime()
  const sent: TipCommand[] = []
  const tip = new TalkingTip({ send: command => sent.push(command), time, config: () => ({ ...DEFAULT_TALK_CONFIG, liveTip }) })
  return { time, sent, tip }
}

describe('the tip', () => {
  it('goes by itself after its time, and stays without one', () => {
    const { time, sent, tip } = setup()
    tip.show('note', '取消了', 1.2)
    time.advance(2)
    expect(sent).toEqual([{ do: 'tip', kind: 'note', text: '取消了' }, { do: 'hide' }])
    tip.show('think', '在想…')
    time.advance(100)
    expect(sent).toHaveLength(3)
  })

  it('takes live words in the place of 在听 and 在想 only', () => {
    const { sent, tip } = setup()
    tip.live('没', '有框')
    tip.show('listen', '在听…松开就好')
    tip.live('', '')
    tip.live('打开', '备忘')
    tip.show('note', '没听清，再说一次', 2)
    tip.live('迟到', '')
    expect(sent.filter(command => command.do === 'live')).toEqual([{ do: 'live', final: '打开', pending: '备忘' }])
    const off = setup(false)
    off.tip.show('listen', '在听…松开就好')
    off.tip.live('打开', '')
    expect(off.sent).toHaveLength(1)
  })

  it('is the tip of the sentence, with the preview card of its source', () => {
    const { sent, tip } = setup()
    const forHearer: Tip = tip
    forHearer.preview('打开备忘录', '打开备忘录', 1, false)
    forHearer.preview('打开备忘录', '打开备忘录', 1, true, 'wake')
    forHearer.hide()
    forHearer.hide()
    expect(sent).toEqual([
      { do: 'preview', heard: '打开备忘录', label: '打开备忘录', seconds: 1, still: false, source: '右 ⌥ 口令' },
      { do: 'preview', heard: '打开备忘录', label: '打开备忘录', seconds: 1, still: true, source: '叫夏目' },
      { do: 'hide' },
    ])
  })

  it('has the dark colours and the fonts of the design tokens', () => {
    expect(tipTheme()).toMatchObject({ bg: '#151917', fg: '#efe6d2', accent: '#9fb8a4', body: 14, small: 12, latin: 'Archivo', cjk: 'PingFang SC' })
  })
})

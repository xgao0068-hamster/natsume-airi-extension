/** The panel "听写待插入": the panel cases of `listen_dictate_spec.lua`. */
import type { PendingDrawing } from './pending'

import { Buffer } from 'node:buffer'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { PENDING_ROOM, PendingPanel } from './pending'
import { DEFAULT_TALK_CONFIG } from './talk-config'

/** The font of the Lua spec: 10 points for each byte, so a Chinese character is 30. */
const bytes = (char: string): number => 10 * Buffer.byteLength(char)

function setup(charWidth: (char: string) => number = bytes) {
  const time = new FakeTime()
  const drawn: PendingDrawing[] = []
  const closed: boolean[] = []
  const copied: string[] = []
  const state = { writable: true }
  const panel = new PendingPanel({
    view: {
      measure: async chars => chars.map(charWidth),
      draw: drawing => drawn.push(drawing),
      close: fade => closed.push(fade),
    },
    time,
    config: () => DEFAULT_TALK_CONFIG,
    copy: async (text) => {
      if (state.writable)
        copied.push(text)
      return state.writable
    },
    log: () => {},
  })
  const rig = {
    time,
    drawn,
    closed,
    copied,
    state,
    panel,
    async show(text: string): Promise<PendingDrawing> {
      await panel.show(text, { target: 7, reason: '输入框变了，没有自动贴' })
      return drawn[drawn.length - 1]!
    },
    async click(button: 'copy' | 'cancel', drawing = drawn[drawn.length - 1]!) {
      await panel.choose(drawing.panel, button)
    },
  }
  return rig
}

const width = (row: string): number => [...row].reduce((sum, char) => sum + bytes(char), 0)

describe('the layout of the panel', () => {
  it('cuts a long text after three lines and copies all of it', async () => {
    const rig = setup()
    const long = '这是一段很长的听写原文，'.repeat(30)
    const { rows, height } = await rig.show(long)
    expect(rows).toHaveLength(3)
    expect(rows[2]!.endsWith('…')).toBe(true)
    expect(rows.join('').length).toBeLessThan(long.length)
    expect(height).toBe(169)
    await rig.click('copy')
    expect(rig.copied).toEqual([long])
  })

  it('draws two lines for two full lines of text', async () => {
    const { rows, height } = await setup().show('两行正好'.repeat(5))
    expect(rows).toHaveLength(2)
    expect(rows.join('')).toBe('两行正好'.repeat(5))
    expect(height).toBe(149)
  })

  it('keeps every line inside, and does not split a word', async () => {
    const text = `${'alpha beta gamma delta '.repeat(3)}end`
    const { rows } = await setup().show(text)
    for (const row of rows) {
      expect(width(row)).toBeLessThanOrEqual(PENDING_ROOM)
      expect(row).toBe(row.trim())
      for (const word of row.split(' '))
        expect(['alpha', 'beta', 'gamma', 'delta', 'end']).toContain(word)
    }
    expect(rows.join(' ')).toBe(text)
  })

  it('puts the rest on the third line and cuts it there, not earlier', async () => {
    const { rows } = await setup().show('这是一段很长的听写原文，'.repeat(17))
    expect(rows).toHaveLength(3)
    expect(rows[2]!.endsWith('…')).toBe(true)
    for (const row of rows)
      expect(width(row)).toBeLessThanOrEqual(PENDING_ROOM)
    expect(width(rows[2]!)).toBeGreaterThan(PENDING_ROOM - 40)
  })

  it('splits a word that is wider than a line', async () => {
    const long = 'x'.repeat(70)
    const { rows } = await setup().show(long)
    for (const row of rows)
      expect(width(row)).toBeLessThanOrEqual(PENDING_ROOM)
    expect(rows.join('')).toBe(long)
  })

  it('lays out 45 characters of 14 points as 23 and 22', async () => {
    const text = [...'今天完成窗口测试确认快捷输入顺畅'.repeat(3)].slice(0, 45).join('')
    const { rows, height } = await setup(() => 14).show(text)
    expect(rows.map(row => [...row].length)).toEqual([23, 22])
    expect(height).toBe(149)
    expect(rows.join('')).not.toContain('…')
  })

  it('does not start a line with a comma', async () => {
    const { rows } = await setup().show('一二三四五六七八九十，后面还有几个字')
    expect(rows).toEqual(['一二三四五六七八九', '十，后面还有几个字'])
  })

  it('adds no space when a long word reaches the third line', async () => {
    const { rows } = await setup().show('x'.repeat(200))
    expect(rows).toHaveLength(3)
    expect(rows[2]!.endsWith('…')).toBe(true)
    for (const row of rows) {
      expect(row).not.toContain(' ')
      expect(width(row)).toBeLessThanOrEqual(PENDING_ROOM)
    }
  })

  it('keeps the spaces of the text on the third line', async () => {
    const text = 'alpha beta gamma delta '.repeat(10)
    const { rows } = await setup().show(text)
    expect(rows).toHaveLength(3)
    const seen = [rows[0], rows[1], rows[2]!.replace('…', '')].join(' ')
    expect(text.startsWith(seen)).toBe(true)
    expect(rows[2]).not.toContain('  ')
  })

  it('is as high as one short line needs', async () => {
    const { rows, height } = await setup().show('短')
    expect(rows).toEqual(['短'])
    expect(height).toBe(129)
  })
})

describe('the buttons of the panel', () => {
  it('goes after 30 s, and the clipboard is not touched', async () => {
    const rig = setup()
    await rig.show('到时收起')
    rig.time.advance(30)
    expect(rig.panel.current()).toBeUndefined()
    expect(rig.closed).toEqual([true])
    expect(rig.copied).toEqual([])
  })

  it('goes at 取消 with a fade, and a panel that is replaced goes without one', async () => {
    const rig = setup()
    await rig.show('第一段')
    const first = rig.drawn[0]!
    const second = await rig.show('第二段')
    expect(rig.closed).toEqual([false])
    await rig.click('copy', first)
    expect(rig.copied).toEqual([])
    expect(rig.panel.current()?.text).toBe('第二段')
    await rig.click('cancel', second)
    expect(rig.closed).toEqual([false, true])
    expect(rig.panel.current()).toBeUndefined()
    expect(rig.time.pending).toBe(0)
  })

  it('ignores a second press while the first copy is in flight', async () => {
    const rig = setup()
    await rig.show('只写一次')
    await Promise.all([rig.click('copy'), rig.click('copy')])
    expect(rig.copied).toHaveLength(1)
  })

  it('takes the buttons away after a copy, and a second click writes nothing', async () => {
    const rig = setup()
    await rig.show('只写一次')
    await rig.click('copy')
    expect(rig.drawn.at(-1)).toMatchObject({ buttons: false, footer: { text: '已复制，请在目标输入框粘贴', tone: 'plain' } })
    await rig.click('copy')
    await rig.click('cancel')
    expect(rig.copied).toEqual(['只写一次'])
    expect(rig.panel.current()).toBeDefined()
    rig.time.advance(1.6)
    expect(rig.panel.current()).toBeUndefined()
  })

  it('says on the panel itself that it cannot copy, and lets you try again', async () => {
    const rig = setup()
    const first = await rig.show('写不进去\n再试一次')
    rig.state.writable = false
    await rig.click('copy')
    expect(rig.drawn.at(-1)).toMatchObject({ panel: first.panel, buttons: true, footer: { text: '暂时写不了剪贴板，可以再点复制', tone: 'error' } })
    rig.state.writable = true
    await rig.click('copy')
    expect(rig.copied).toEqual(['写不进去\n再试一次'])
    rig.time.advance(1.6)
    expect(rig.closed).toEqual([true])
  })

  it('does not come when it is closed while it is measured, or when the helper is gone', async () => {
    const rig = setup()
    const coming = rig.panel.show('来不及', { reason: '' })
    rig.panel.close(false)
    await coming
    expect(rig.drawn).toEqual([])
    await rig.show('小程序没了')
    rig.panel.lost()
    expect(rig.panel.current()).toBeUndefined()
    expect(rig.time.pending).toBe(0)
  })

  it('comes also when the helper does not say how wide the words are', async () => {
    const drawn: PendingDrawing[] = []
    const panel = new PendingPanel({
      view: {
        measure: async () => {
          throw new Error('helper-timeout')
        },
        draw: drawing => drawn.push(drawing),
        close: () => {},
      },
      time: new FakeTime(),
      config: () => DEFAULT_TALK_CONFIG,
      copy: async () => true,
      log: () => {},
    })
    await panel.show('明天开会', { reason: '' })
    expect(drawn[0]!.rows).toEqual(['明天开会'])
  })
})

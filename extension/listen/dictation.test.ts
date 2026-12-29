/** Dictation: the paste cases of `listen_dictate_spec.lua`. */
import type { TypingDesk } from './dictation'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { Dictation, HELPER_FAILED } from './dictation'

interface Board { text: string, temporary: boolean }

function setup() {
  const time = new FakeTime()
  const calls: string[] = []
  const logs: unknown[] = []
  const state = {
    /** What has the focus now. `undefined`: no field that takes text. */
    focus: 'editor field' as string | undefined,
    board: { text: '原来的剪贴板', temporary: false } as Board,
    count: 1,
    readable: true,
    rejectWrite: false,
    afterClear: undefined as (() => void) | undefined,
    /** The request that gets no answer. The work behind it is done all the same. */
    failing: undefined as 'same' | 'write' | 'paste' | undefined,
    /** Runs while the copy of the clipboard is made. */
    whileSaving: undefined as (() => void) | undefined,
  }
  const targets = new Map<number, string>()
  const snapshots = new Map<number, Board>()
  const owned = new Map<number, number>()
  let last = 0
  const copy = (text: string, temporary = false): void => {
    state.board = { text, temporary }
    state.count += 1
  }
  const fail = (request: 'same' | 'write' | 'paste'): void => {
    if (state.failing === request)
      throw new Error('helper-timeout')
  }
  const desk: TypingDesk = {
    target: async () => {
      if (state.focus === undefined)
        return undefined
      targets.set(++last, state.focus)
      return last
    },
    same: async (target) => {
      fail('same')
      return targets.get(target) === state.focus
    },
    count: async () => state.count,
    save: async () => {
      if (!state.readable)
        return undefined
      state.whileSaving?.()
      snapshots.set(++last, { ...state.board })
      return { id: last, count: state.count }
    },
    write: async (text, expected, snapshot) => {
      if (expected !== undefined && expected !== state.count)
        return undefined
      copy(state.rejectWrite ? '' : text, expected !== undefined)
      if (snapshot !== undefined)
        owned.set(snapshot, state.count)
      if (state.rejectWrite) {
        state.afterClear?.()
        return undefined
      }
      fail('write')
      return state.count
    },
    restore: async (snapshot) => {
      const saved = snapshots.get(snapshot)
      if (!saved || state.count !== owned.get(snapshot))
        return false
      state.board = { ...saved }
      state.count += 1
      return true
    },
    drop: async snapshot => void snapshots.delete(snapshot),
    paste: async (target) => {
      if (targets.get(target) !== state.focus)
        return false
      calls.push(`paste ${state.board.text} into ${state.focus}`)
      fail('paste')
      return true
    },
  }
  const dictation = new Dictation({
    desk,
    time,
    tip: { show: (kind, text) => calls.push(`${kind} ${text}`), hide: () => calls.push('hide') },
    pending: { show: async (text, { target, reason }) => void calls.push(`pending ${text} ${target === undefined ? 'no field' : 'field'} ${reason}`) },
    log: (event, fields) => logs.push({ event, fields }),
  })
  const rig = {
    desk,
    time,
    calls,
    logs,
    state,
    snapshots,
    copy,
    dictation,
    type: (text: string) => dictation.insert(text, dictation.remember()),
    /** The restore that is due. */
    async later(seconds = 1) {
      time.advance(seconds)
      await dictation.insert('', undefined)
    },
    pastes: () => calls.filter(call => call.startsWith('paste ')),
    offered: () => calls.filter(call => call.startsWith('pending ')),
  }
  return rig
}

describe('dictation', () => {
  it('pastes through the clipboard, marked as temporary, and puts the old content back after 0.8 s', async () => {
    const rig = setup()
    await rig.type('  明天下午三点开会。 ')
    expect(rig.state.board).toEqual({ text: '明天下午三点开会。', temporary: true })
    expect(rig.pastes()).toEqual(['paste 明天下午三点开会。 into editor field'])
    expect(rig.calls).toContain('done 打进去了')
    await rig.later(0.5)
    expect(rig.state.board.text).toBe('明天下午三点开会。')
    await rig.later(0.4)
    expect(rig.state.board).toEqual({ text: '原来的剪贴板', temporary: false })
    expect(rig.snapshots.size).toBe(0)
    await rig.type('   ')
    expect(rig.pastes()).toHaveLength(1)
  })

  it('goes back to the first content after two dictations', async () => {
    const rig = setup()
    await rig.type('第一次')
    rig.time.advance(0.5)
    await rig.type('第二次')
    await rig.later(0.4)
    expect(rig.state.board.text).toBe('第二次')
    await rig.later(0.5)
    expect(rig.state.board.text).toBe('原来的剪贴板')
    expect(rig.snapshots.size).toBe(0)
  })

  it('puts nothing back after you copied something yourself', async () => {
    const rig = setup()
    await rig.type('同文')
    rig.copy('同文')
    await rig.later()
    expect(rig.state.board).toEqual({ text: '同文', temporary: false })
  })

  it.each([
    ['you went to a chat application', 'chat field'],
    ['you went to another window of the editor', 'second window field'],
    ['the window was closed', undefined],
    ['you chose another field of the window', 'other field'],
    ['only the window has the focus', undefined],
  ])('offers the text when %s', async (_why, focus) => {
    const rig = setup()
    const target = rig.dictation.remember()
    await target
    rig.state.focus = focus
    const before = rig.state.count
    await rig.dictation.insert('待插入原文', target)
    expect(rig.pastes()).toEqual([])
    expect(rig.state.count).toBe(before)
    expect(rig.offered()).toEqual(['pending 待插入原文 field 输入框变了，没有自动贴'])
    expect(rig.calls[0]).toBe('hide')
  })

  it('takes the field of the press, not the one at the end of the words', async () => {
    const rig = setup()
    const target = rig.dictation.remember()
    rig.state.focus = 'second window field'
    await rig.dictation.insert('录音时切窗', target)
    // The fake reads the focus at the call, as the helper does at the press.
    expect(rig.pastes()).toEqual([])
    expect(rig.offered()).toHaveLength(1)
  })

  it('puts the clipboard back when the focus moves while the copy is made', async () => {
    const rig = setup()
    rig.state.whileSaving = () => {
      rig.state.focus = 'other field'
    }
    await rig.type('准备粘贴时换了焦点')
    expect(rig.state.board.text).toBe('原来的剪贴板')
    expect(rig.pastes()).toEqual([])
    expect(rig.offered()).toHaveLength(1)
  })

  it('offers the text when no field was found at the press, also if there is one now', async () => {
    const rig = setup()
    rig.state.focus = undefined
    const target = rig.dictation.remember()
    await target
    rig.state.focus = 'editor field'
    await rig.dictation.insert('自己选去向', target)
    expect(rig.pastes()).toEqual([])
    expect(rig.offered()).toEqual(['pending 自己选去向 no field 没认出输入框，没有自动贴'])
  })

  it.each(['unreadable', 'changed', 'rejected', 'interrupted'])('offers multiline text when the clipboard is %s', async (failure) => {
    const rig = setup()
    const text = '第一行\n第二行'
    rig.state.readable = failure !== 'unreadable'
    rig.state.rejectWrite = failure === 'rejected' || failure === 'interrupted'
    if (failure === 'changed') {
      const write = rig.desk.write
      rig.desk.write = async (...args) => {
        rig.copy('新内容')
        return write(...args)
      }
    }
    if (failure === 'interrupted')
      rig.state.afterClear = () => rig.copy('新内容')
    await rig.type(text)
    await rig.later()
    expect(rig.pastes()).toEqual([])
    expect(rig.state.board.text).toBe(['changed', 'interrupted'].includes(failure) ? '新内容' : '原来的剪贴板')
    expect(rig.snapshots.size).toBe(0)
    expect(rig.offered()).toEqual([`pending ${text} field 剪贴板暂时不可用，没有自动贴`])
    expect(rig.logs).toEqual([])
  })

  it('never treats a competing copy as a timed-out write', async () => {
    const rig = setup()
    const write = rig.desk.write
    rig.desk.write = async (...args) => {
      rig.copy('新内容')
      await write(...args)
      // Lose the reply after the helper rejected the write.
      throw new Error('helper-timeout')
    }
    await rig.type('明天开会')
    await rig.later()
    expect(rig.state.board.text).toBe('新内容')
    expect(rig.snapshots.size).toBe(0)
  })

  it('logs the number of characters and never the words', async () => {
    const rig = setup()
    await rig.type('一句私下的话')
    expect(rig.logs).toEqual([{ event: 'dictated', fields: { chars: 6 } }])
  })

  it('gives the words to the panel and puts the clipboard back when the helper does not answer', async () => {
    const rig = setup()
    rig.state.failing = 'paste'
    await rig.type('明天开会')
    expect(rig.offered()).toEqual([`pending 明天开会 no field ${HELPER_FAILED}`])
    await rig.later(0.9)
    expect(rig.state.board).toEqual({ text: '原来的剪贴板', temporary: false })
  })

  it('puts the clipboard back when the write had no answer and was done all the same', async () => {
    const rig = setup()
    rig.state.failing = 'write'
    await rig.type('明天开会')
    expect(rig.offered()).toEqual([`pending 明天开会 no field ${HELPER_FAILED}`])
    await rig.later(0.9)
    expect(rig.state.board.text).toBe('原来的剪贴板')
  })

  it('gives the words to the panel when the field cannot be asked for', async () => {
    const rig = setup()
    rig.state.failing = 'same'
    await rig.type('明天开会')
    expect(rig.offered()).toEqual([`pending 明天开会 no field ${HELPER_FAILED}`])
    expect(rig.state.board.text).toBe('原来的剪贴板')
  })

  it('forgets what it borrowed from a helper that was started again', async () => {
    const rig = setup()
    await rig.type('明天开会')
    rig.dictation.lost()
    await rig.later(0.9)
    expect(rig.state.board.text).toBe('明天开会')
  })
})

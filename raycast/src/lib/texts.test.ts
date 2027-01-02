import { describe, expect, it } from 'vitest'

import { ASK_LIMITS } from '../../../extension/main/ask-queue'
import { ASK_FAILURES } from '../../../extension/shared/ask'
import {
  AFTER_SEND_NOTE,
  ASK_ERROR_TEXTS,
  ASK_TEXTS,
  BOARD_ERROR_TEXTS,
  BOARD_TEXTS,
  CONTROL_ERROR_TEXTS,
  CONTROL_OK_TEXTS,
  PHASE_TEXTS,
  QUEUED_TEXT,
  SCALE_TEXTS,
  SHORTCUT_ERROR_TEXTS,
  SHORTCUT_TEXTS,
} from './texts'

const CJK = /[\u4E00-\u9FFF]/

function allTexts(): string[] {
  const texts: string[] = [AFTER_SEND_NOTE, QUEUED_TEXT, SCALE_TEXTS.atMax, SCALE_TEXTS.atMin, SCALE_TEXTS.bigger(125), SCALE_TEXTS.smaller(80)]
  for (const message of [...Object.values(ASK_ERROR_TEXTS), ...Object.values(CONTROL_ERROR_TEXTS), ...Object.values(SHORTCUT_ERROR_TEXTS)])
    texts.push(message.title, message.detail)
  texts.push(...Object.values(PHASE_TEXTS), ...Object.values(CONTROL_OK_TEXTS), ...Object.values(ASK_TEXTS))
  texts.push(SHORTCUT_TEXTS.searchPlaceholder, SHORTCUT_TEXTS.empty, SHORTCUT_TEXTS.running('甲'), SHORTCUT_TEXTS.done('甲'), SHORTCUT_TEXTS.runAction, SHORTCUT_TEXTS.title)
  texts.push(...Object.values(BOARD_ERROR_TEXTS))
  for (const value of Object.values(BOARD_TEXTS))
    texts.push(typeof value === 'string' ? value : value('甲' as never))
  return texts
}

describe('the texts for the user', () => {
  it('are all in Chinese', () => {
    for (const text of allTexts())
      expect(text, text).toMatch(CJK)
  })

  it('say in plain words what the user can do about each failure of a question', () => {
    expect(ASK_ERROR_TEXTS['not-running'].detail).toContain('打开 AIRI')
    expect(ASK_ERROR_TEXTS['no-token'].detail).toContain('没有发出去')
    expect(ASK_ERROR_TEXTS['update-extension'].title).toContain('更新')
    expect(ASK_ERROR_TEXTS['update-raycast'].title).toContain('更新')
    expect(ASK_ERROR_TEXTS['no-answer'].detail).toContain('不会自动再发')
    expect(ASK_ERROR_TEXTS['connection-lost'].detail).toContain('不会自动再发')
    expect(ASK_ERROR_TEXTS['not-ready'].detail).toContain('没有发出去')
    expect(AFTER_SEND_NOTE).toContain('不会自动重发')
  })

  it('have words for every failure that the extension can say', () => {
    for (const code of ASK_FAILURES)
      expect(ASK_ERROR_TEXTS[code], code).toBeDefined()
  })

  it('give the wait of the answer in seconds that match the limit', () => {
    expect(ASK_ERROR_TEXTS['no-answer'].detail).toContain(`${ASK_LIMITS.answerTimeoutMs / 1000} 秒`)
  })
})

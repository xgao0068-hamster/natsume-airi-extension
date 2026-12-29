import { expect, it } from 'vitest'

import { beatStatus } from './beat-status'

it('only reports missing permission on an explicit denial', () => {
  const state = { listening: true, permission: 'granted', failed: false } as const
  expect(beatStatus('wanted', state)).toContain('正在找拍')
  expect(beatStatus('wanted', { ...state, period: 500 })).toBe('已跟拍')
  expect(beatStatus('wanted', { ...state, listening: false, failed: true })).toContain('监听失败')
  expect(beatStatus('wanted', { ...state, listening: false, permission: 'missing' })).toContain('缺少')
  expect(beatStatus('wanted', { ...state, listening: false, permission: 'unknown' })).toBe('状态未知')
  expect(beatStatus('paused', state)).toContain('暂时避让')
  expect(beatStatus('paused', state)).not.toContain('听写')
  expect(beatStatus('off', state)).toBe('已关闭')
  expect(beatStatus('waiting', state)).toBe('等待音乐')
})

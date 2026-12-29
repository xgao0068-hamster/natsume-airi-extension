import type { BeatPermission } from '../shared/desk'

export type BeatMode = 'off' | 'waiting' | 'paused' | 'wanted'

export function beatStatus(mode: BeatMode, state?: { listening: boolean, permission: BeatPermission, failed: boolean, period?: number }): string {
  if (mode === 'off')
    return '已关闭'
  if (!state)
    return '状态未知'
  if (mode === 'paused')
    return '暂时避让，听写或需要安静时暂停跟拍'
  if (state.permission === 'missing')
    return '缺少屏幕与系统录音权限，允许后请重新检查'
  if (mode === 'waiting')
    return '等待音乐'
  if (state.failed)
    return '监听失败，请重新检查'
  if (state.permission !== 'granted')
    return '状态未知'
  if (!state.listening)
    return '等待音乐'
  return state.period ? '已跟拍' : '正在找拍，还没听到稳定的节拍'
}

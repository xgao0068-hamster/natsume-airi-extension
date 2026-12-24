/**
 * The account that the stage gives of a few seconds (`stage-stats`), as the lines that `measure:cpu` prints.
 * It runs nothing, so a test can run it.
 */

import type { StageStats } from '../../extension/shared/messages'

/** The parts that do not lie inside one another: what they leave of `frame` is the rest of it. */
const APART = ['cloth', 'soft', 'glint', 'render', 'pace', 'hair', 'hit', 'symbols']
/** These parts are counted only, and take no time of their own. */
const COUNTS = ['refresh', 'sleep', 'woken', 'late', 'fill', 'bendAgain', 'meshKept', 'bodySlow', 'allSlow']
/** These are waits, not work: how late the timer of a sleep and the refresh after it came. */
const WAITS = ['timerLate', 'refreshWait']

export function stageStatsLines(stats: StageStats): string[] {
  const seconds = stats.seconds > 0 ? stats.seconds : 1
  const perSecond = (count: number): string => (count / seconds).toFixed(1)
  /** A time as a share of one core. */
  const core = (ms: number): string => `${(ms / (seconds * 10)).toFixed(2)}%`
  const share = (ms: number): string => `${(ms / (seconds * 10)).toFixed(1)}%`
  const frames = stats.paces.reduce((total, pace) => total + pace.frames, 0)

  const lines = [
    `她自己数的 ${stats.seconds} 秒：屏 ${stats.hertz} Hz，档位 ${stats.tier}（呼吸 ${stats.restFps} / 动 ${stats.movingFps} 帧），画布 ${stats.width}×${stats.height} 像素（${stats.resolution} 倍），模型 ${stats.models} 个，气流 ${stats.breeze ? '开' : '关'}，光 ${stats.sheen ? '开' : '关'}${stats.game ? '，游戏中' : ''}`,
    `每秒画 ${perSecond(frames)} 帧`,
    '',
    '各节拍（占时间、每秒帧数、进入次数）：',
    ...stats.paces.map(pace => `  ${pace.name}：${share(pace.ms)}，${pace.ms > 0 ? (pace.frames * 1000 / pace.ms).toFixed(1) : '0'} 帧，${pace.entered} 次`),
    '',
    '为什么不是休息档（占时间、开始次数）：',
    ...(stats.why.length === 0
      ? ['  一直是休息档']
      : [...stats.why].sort((a, b) => b.ms - a.ms).map(reason => `  ${reason.name}：${share(reason.ms)}，${reason.rises} 次`)),
    '',
    '每帧各项（占单核、每秒次数、每次毫秒）：',
  ]

  const timed = stats.parts.filter(part => !COUNTS.includes(part.name) && !WAITS.includes(part.name)).sort((a, b) => b.ms - a.ms)
  for (const part of timed)
    lines.push(`  ${part.name}：${core(part.ms)}，${perSecond(part.calls)} 次，${part.calls > 0 ? (part.ms / part.calls).toFixed(2) : '0'} ms`)
  const frame = stats.parts.find(part => part.name === 'frame')
  if (frame) {
    const known = stats.parts.filter(part => APART.includes(part.name)).reduce((total, part) => total + part.ms, 0)
    lines.push(`  frame 里没分到项的：${core(Math.max(0, frame.ms - known))}`)
  }
  const counted = stats.parts.filter(part => COUNTS.includes(part.name)).map(part => `${part.name} ${perSecond(part.calls)}`)
  if (counted.length > 0)
    lines.push(`  只计次（每秒）：${counted.join('，')}`)

  const waits = stats.parts.filter(part => WAITS.includes(part.name) && part.calls > 0)
  if (waits.length > 0) {
    const each = waits.map(part => `${part.name} ${perSecond(part.calls)} 次 ${(part.ms / part.calls).toFixed(2)} ms`)
    lines.push(`  睡后的耽搁（每秒次数、平均毫秒）：${each.join('，')}`)
  }

  if (stats.speeds?.length) {
    lines.push('', '网格点在屏幕上的速度（屏幕像素/秒：中位、九成、最大；超过 60 就是一帧挪过 1 像素）：')
    for (const speed of stats.speeds)
      lines.push(`  ${speed.name}：${speed.median}、${speed.p90}、${speed.max}（${speed.frames} 帧）`)
  }
  if (stats.fastest?.length) {
    lines.push('', '超过 60 像素/秒时最快的网格（帧数、最大像素/秒）：')
    for (const mesh of stats.fastest)
      lines.push(`  ${mesh.name}：${mesh.frames} 帧，${mesh.max}`)
  }
  if (stats.jumps?.length) {
    lines.push('', '判成跳变、没省掉网格更新的参数和部件（每秒次数）：')
    for (const jump of stats.jumps)
      lines.push(`  ${jump.name}：${perSecond(jump.count)}`)
  }

  lines.push('', '主层发来的消息（条数、每秒条数、处理占单核）：')
  if (stats.messages.length === 0)
    lines.push('  没有')
  for (const message of [...stats.messages].sort((a, b) => b.count - a.count))
    lines.push(`  ${message.name}：${message.count} 条，每秒 ${perSecond(message.count)}，${core(message.ms)}`)
  return lines
}

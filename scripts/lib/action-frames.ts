import type { Pace } from '../../extension/stage/src/frame-rate'

/** One completed draw. Its pace and budget apply to the interval that follows. */
export interface ActionFrame {
  action: string
  end: number
  renderMs: number
  pace: Pace
  budgetMs: number
}

const round = (value: number): number => Number(value.toFixed(3))

function distribution(values: number[]) {
  values.sort((a, b) => a - b)
  const rank = (percent: number): number => round(values[Math.ceil(values.length * percent / 100) - 1]!)
  return { p95: rank(95), p99: rank(99), max: rank(100) }
}

export function actionReport(frames: readonly ActionFrame[]) {
  if (frames.length < 2)
    throw new Error('没有足够的舞台绘制记录，请检查舞台版本和窗口状态。')

  // The first completion anchors the clock. Keep the gap across every change of action.
  const intervals = frames.slice(1).map((frame, index) => {
    const previous = frames[index]!
    const gap = frame.end - previous.end
    return {
      action: frame.action,
      atMs: round(frame.end - frames[0]!.end),
      intervalMs: round(gap),
      renderMs: round(frame.renderMs),
      pace: previous.pace,
      budgetMs: round(previous.budgetMs),
      // A diagnostic only. Allow half an interval for scheduling and draw-time jitter.
      late: gap > 1.5 * previous.budgetMs,
    }
  })

  function summary(samples: typeof intervals) {
    const delay = (sample: typeof intervals[number]): number => sample.intervalMs - sample.budgetMs
    const late = samples.filter(sample => sample.late)
    return {
      count: samples.length,
      intervalMs: distribution(samples.map(sample => sample.intervalMs)),
      renderMs: distribution(samples.map(sample => sample.renderMs)),
      longest: samples.reduce((a, b) => a.intervalMs >= b.intervalMs ? a : b),
      late: late.length,
      worstDelay: late.length ? late.reduce((a, b) => delay(a) >= delay(b) ? a : b) : null,
    }
  }
  const names = new Set(intervals.map(frame => frame.action))
  return {
    overall: summary(intervals),
    actions: [...names].map(action => ({ action, ...summary(intervals.filter(frame => frame.action === action)) })),
  }
}

export type ActionReport = ReturnType<typeof actionReport>

export function actionLines(report: ActionReport): string[] {
  const describe = (part: ActionReport['overall'], name: string): string => {
    const { intervalMs, renderMs, longest, late, worstDelay } = part
    const delay = worstDelay ? `，超时最多在${worstDelay.action}（间隔 ${worstDelay.intervalMs} ms，目标 ${worstDelay.budgetMs} ms，绘制 ${worstDelay.renderMs} ms）` : ''
    return `  ${name}（${part.count} 次）：出帧间隔 P95 ${intervalMs.p95}，P99 ${intervalMs.p99}，最长 ${intervalMs.max} ms（${longest.action}，第 ${longest.atMs} ms，目标 ${longest.budgetMs} ms，绘制 ${longest.renderMs} ms）`
      + `；绘制耗时 P95 ${renderMs.p95}，P99 ${renderMs.p99}，最长 ${renderMs.max} ms；超过目标 1.5 倍 ${late} 次${delay}`
  }
  return ['【固定动作】单位为毫秒，仅供诊断。', describe(report.overall, '全程'), ...report.actions.map(part => describe(part, part.action))]
}

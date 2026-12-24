/**
 * The main process of `npm run measure:stage`, which bundles this file and starts it in Electron. It has no
 * unit test, because it needs a display and the Cubism Core.
 */

import type { StageInbound } from '../../extension/shared/messages'
import type { StatsReport } from '../../extension/stage/src/frame-stats'

import { execFile } from 'node:child_process'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

import { app, BrowserWindow, screen } from 'electron'

import { STAGE_WINDOW_OPTIONS } from '../../extension/main/stage-window'
import { windowSizeFor } from '../../extension/shared/stage-frame'
import { STATS_EVENT, STATS_REPORT_EVENT } from '../../extension/stage/src/frame-stats'
import { cpuShares, parsePs, PS_ARGS } from './cpu-sample'

const run = promisify(execFile)

/** The models of every pose and direction load in this time. */
const LOAD_MS = 15_000
const SETTLE_MS = 5000
/** While she moves, something new begins this often. */
const ACT_EVERY_MS = 2000
/** After the share is taken, the numbers of the page are counted for this long. */
const PARTS_MS = 5500
/** A call into the page that does not come back in this time is a fault, and not waited for. */
const PAGE_MS = 15_000

const ACTS: readonly StageInbound[] = [
  { v: 1, type: 'speech.start', durationMs: 1800 },
  { v: 1, type: 'expression.set', name: 'smile', holdMs: 1500 },
  { v: 1, type: 'action.play', name: 'wave' },
  { v: 1, type: 'facing.set', degrees: -45 },
  { v: 1, type: 'facing.set', degrees: 0 },
]

async function main(): Promise<void> {
  const { url, seconds, scale } = JSON.parse(process.argv.at(-1)!) as { url: string, seconds: number, scale: number }
  await app.whenReady()

  const window = new BrowserWindow({
    ...STAGE_WINDOW_OPTIONS,
    ...windowSizeFor(scale),
    // A plain window of its own: no panel, and no preload, for the page has the stand-in of the preview.
    type: undefined,
    show: true,
    alwaysOnTop: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  await window.loadURL(url)
  const page = <T>(code: string): Promise<T> => {
    const answered = new AbortController()
    return Promise.race([
      window.webContents.executeJavaScript(code) as Promise<T>,
      sleep(PAGE_MS, undefined, { signal: answered.signal }).then((): never => {
        throw new Error(`舞台页面 ${PAGE_MS / 1000} 秒没有回应。`)
      }),
    ]).finally(() => answered.abort())
  }
  window.webContents.on('render-process-gone', (_, details) => {
    console.error(`舞台页面的进程没了：${details.reason}。`)
    app.exit(1)
  })
  const send = (message: StageInbound): Promise<unknown> => page(`window.postMessage(${JSON.stringify(message)}, location.origin)`)
  await sleep(LOAD_MS)
  await page(`window.__reports = []; window.addEventListener(${JSON.stringify(STATS_REPORT_EVENT)}, event => window.__reports.push(event.detail))`)

  const look = async () => parsePs((await run('ps', PS_ARGS, { maxBuffer: 16 * 1024 * 1024 })).stdout)
  const renderer = window.webContents.getOSProcessId()
  const gpu = app.getAppMetrics().find(metric => metric.type === 'GPU')?.pid

  /** What one part takes, about: she settles, the share is taken, and the parts are counted. */
  const partSeconds = Math.round((SETTLE_MS + PARTS_MS) / 1000 + seconds)

  async function measure(title: string, during?: () => Promise<void>): Promise<void> {
    console.info(`\n开始量「${title}」，约 ${partSeconds} 秒……`)
    await send({ v: 1, type: 'motion.set', state: 'standing' })
    await sleep(SETTLE_MS)
    const before = await look()
    const from = performance.now()
    let acting = true
    const acts = (async () => {
      while (acting && during)
        await during()
    })()
    await sleep(seconds * 1000)
    const after = await look()
    const wall = performance.now() - from
    acting = false
    await acts
    const shares = cpuShares(before, after, wall)
    const share = (pid: number | undefined): string => shares.find(sample => sample.pid === pid)?.share.toFixed(1) ?? '?'
    console.info(`\n【${title}】渲染进程 ${share(renderer)}%　GPU 进程 ${share(gpu)}%`)

    // The numbers of the page are measured apart, for taking them costs a little too.
    await page(`window.__reports.length = 0; window.dispatchEvent(new CustomEvent(${JSON.stringify(STATS_EVENT)}, { detail: true }))`)
    let more = true
    const again = (async () => {
      while (more && during)
        await during()
    })()
    await sleep(PARTS_MS)
    more = false
    await again
    const reports = await page<StatsReport[]>(`window.dispatchEvent(new CustomEvent(${JSON.stringify(STATS_EVENT)}, { detail: false })), window.__reports`)
    print(reports)
  }

  function print(reports: readonly StatsReport[]): void {
    const total = reports.reduce((sum, report) => sum + report.seconds, 0)
    if (total === 0) {
      console.info('  页面没有给出分项（这一版没有性能标记）。')
      return
    }
    const names = [...new Set(reports.flatMap(report => Object.keys(report.parts)))]
    for (const name of names) {
      const calls = reports.reduce((sum, report) => sum + (report.parts[name]?.calls ?? 0), 0)
      const ms = reports.reduce((sum, report) => sum + (report.parts[name]?.ms ?? 0), 0)
      console.info(`  ${name.padEnd(8)} 每秒 ${(calls / total).toFixed(1)} 次　每次 ${(ms / Math.max(1, calls)).toFixed(2)} ms　每秒 ${(ms / total).toFixed(1)} ms`)
    }
  }

  console.info(`主屏 ${screen.getPrimaryDisplay().displayFrequency} Hz，缩放 ${scale}，每段量 ${seconds} 秒。百分比按单核算。`)
  console.info(`两段一共约 ${2 * partSeconds} 秒，两段都出了结果才算完。`)
  await measure('站着只呼吸')
  let next = 0
  await measure('有动作', async () => {
    await send(ACTS[next++ % ACTS.length]!)
    await sleep(ACT_EVERY_MS)
  })
  console.info('\n量完了。')
  app.quit()
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  app.exit(1)
})

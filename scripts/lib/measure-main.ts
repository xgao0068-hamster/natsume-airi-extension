/**
 * The main process of `npm run measure:stage`, which bundles this file and starts it in Electron. It has no
 * unit test, because it needs a display and the Cubism Core.
 */

import type { StageInbound, StageStats } from '../../extension/shared/messages'

import { execFile } from 'node:child_process'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'

import { app, BrowserWindow, screen } from 'electron'

import { systemClock } from '../../extension/main/ports'
import { STAGE_WINDOW_OPTIONS } from '../../extension/main/stage-window'
import { windowSizeFor } from '../../extension/shared/stage-frame'
import { cpuShares, parsePs, PS_ARGS } from './cpu-sample'
import { stageStatsLines } from './stage-stats-text'
import { startUsualTime } from './usual-time'

const run = promisify(execFile)

/**
 * The models of every pose and direction load after the page is there. They are taken to be loaded when no
 * file was asked for in `LOAD_QUIET_MS`, but not before `LOAD_MIN_MS`, and not waited for after `LOAD_MAX_MS`.
 */
const LOAD_QUIET_MS = 1500
const LOAD_MIN_MS = 2000
const LOAD_MAX_MS = 8000
const SETTLE_MS = 500
/** The account comes this long after its time at the latest. */
const ACCOUNT_GRACE_MS = 2000
/** A call into the page that does not come back in this time is a fault, and not waited for. */
const PAGE_MS = 5000

/** Resolves with the account of the page, when it sends one. */
const ACCOUNT_CODE = `new Promise((resolve) => {
  addEventListener('message', function take(event) {
    if (event.data?.type !== 'stats.report')
      return
    removeEventListener('message', take)
    resolve(event.data.stats)
  })
})`

async function main(): Promise<void> {
  const { url, seconds, scale, budgetMs, restFps } = JSON.parse(process.argv.at(-1)!) as { url: string, seconds: number, scale: number, budgetMs: number, restFps?: number }
  await app.whenReady()
  setTimeout(() => {
    console.error('\n时间到了还没量完，停在这里。上面印出来的结果有效。')
    app.exit(1)
  }, budgetMs)

  const window = new BrowserWindow({
    ...STAGE_WINDOW_OPTIONS,
    ...windowSizeFor(scale),
    // A plain window of its own: no panel, and no preload, for the page has the stand-in of the preview.
    type: undefined,
    show: true,
    alwaysOnTop: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  let askedAt = performance.now()
  window.webContents.session.webRequest.onCompleted(() => {
    askedAt = performance.now()
  })
  window.webContents.on('render-process-gone', (_, details) => {
    console.error(`舞台页面的进程没了：${details.reason}。`)
    app.exit(1)
  })
  const loadFrom = performance.now()
  await window.loadURL(url)

  const page = <T>(code: string, timeoutMs = PAGE_MS): Promise<T> => {
    const answered = new AbortController()
    return Promise.race([
      window.webContents.executeJavaScript(code) as Promise<T>,
      sleep(timeoutMs, undefined, { signal: answered.signal }).then((): never => {
        throw new Error(`舞台页面 ${timeoutMs / 1000} 秒没有回应。`)
      }),
    ]).finally(() => answered.abort())
  }
  const send = (message: StageInbound): Promise<unknown> => page(`window.postMessage(${JSON.stringify(message)}, location.origin)`)

  const loading = (): boolean => performance.now() - askedAt < LOAD_QUIET_MS || performance.now() - loadFrom < LOAD_MIN_MS
  while (loading() && performance.now() - loadFrom < LOAD_MAX_MS)
    await sleep(100)
  if (loading())
    console.info(`等了 ${LOAD_MAX_MS / 1000} 秒模型还在装，先量；第一段可能偏高。`)

  const look = async () => parsePs((await run('ps', PS_ARGS, { maxBuffer: 16 * 1024 * 1024 })).stdout)
  const renderer = window.webContents.getOSProcessId()
  const gpu = app.getAppMetrics().find(metric => metric.type === 'GPU')?.pid
  /** False once a part got no account: an older stage, which is not asked again. */
  let accounts = true

  /** Takes the share of the processor and the account of the stage over the same seconds. */
  async function measure(title: string, usual: boolean): Promise<void> {
    console.info(`\n开始量「${title}」，${seconds} 秒……`)
    await send({ v: 1, type: 'motion.set', state: 'standing' })
    await sleep(SETTLE_MS)
    let account: Promise<StageStats | undefined> = Promise.resolve(undefined)
    if (accounts) {
      // It listens before the page is asked: the calls into the page run in their order.
      account = page<StageStats>(ACCOUNT_CODE, seconds * 1000 + ACCOUNT_GRACE_MS).catch(() => undefined)
      await send({ v: 1, type: 'stats.measure', ms: seconds * 1000 })
    }
    const end = usual
      ? startUsualTime({ clock: systemClock, send: message => void send(message).catch((error: unknown) => console.error(String(error))) })
      : undefined
    const before = await look()
    const from = performance.now()
    await sleep(seconds * 1000)
    const after = await look()
    const shares = cpuShares(before, after, performance.now() - from)
    end?.()
    const share = (pid: number | undefined): string => shares.find(sample => sample.pid === pid)?.share.toFixed(1) ?? '?'
    console.info(`【${title}】渲染进程 ${share(renderer)}%　GPU 进程 ${share(gpu)}%`)

    const stats = await account
    if (stats) {
      console.info(stageStatsLines(stats).join('\n'))
      return
    }
    accounts = false
    console.info('  页面没有给账单：这一版的舞台还不会列账。')
  }

  console.info(`主屏 ${screen.getPrimaryDisplay().displayFrequency} Hz，缩放 ${scale}，每段量 ${seconds} 秒。百分比按单核算。`)
  if (restFps === 30 || restFps === 24 || restFps === 20) {
    console.info(`休息档按 ${restFps} 帧量。`)
    await send({ v: 1, type: 'rest-fps.set', fps: restFps })
  }
  await measure('站着只呼吸', false)
  await measure('平常待着', true)
  console.info('\n量完了。')
  app.exit(0)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  app.exit(1)
})

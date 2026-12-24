/**
 * How much processor time the installed app takes now, on the real machine. It reads `ps` and changes
 * nothing. Leave her standing and do not touch her for the time of it.
 *
 *   npm run measure:cpu
 *   npm run measure:cpu -- --seconds 60 --pid <renderer pid> --app AIRI.app
 *
 * It asks her which process draws her. An installed version that cannot say so is measured too: then the
 * busiest renderer is taken for hers. In the last 10 seconds it also has her stage count what it does
 * (`stage-stats`), and prints that account beside the share of the same seconds.
 */

import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs, promisify } from 'node:util'

import type { StageStats } from '../extension/shared/messages'

import { cpuShares, parsePs, processKind, PS_ARGS } from './lib/cpu-sample'
import { stageStatsLines } from './lib/stage-stats-text'

const run = promisify(execFile)

/** The time that the stage counts for one `stage-stats` question, as `STATS_MEASURE_MS` of the extension. */
const ACCOUNT_MS = 10_000

/** Asks her one question on the control socket. `undefined` when nothing answers in time. */
function ask(type: string, timeoutMs: number, more: Record<string, unknown> = {}): Promise<Record<string, unknown> | undefined> {
  const path = join(homedir(), 'Library', 'Application Support', 'natsume', 'natsume.sock')
  return new Promise((resolve) => {
    const socket = createConnection(path)
    let text = ''
    const done = (reply?: Record<string, unknown>): void => {
      socket.destroy()
      resolve(reply)
    }
    socket.setTimeout(timeoutMs, () => done())
    socket.on('error', () => done())
    socket.on('connect', () => socket.write(`${JSON.stringify({ v: 1, type, ...more })}\n`))
    socket.on('data', (data) => {
      text += data.toString('utf8')
      if (!text.includes('\n'))
        return
      try {
        done(JSON.parse(text.slice(0, text.indexOf('\n'))) as Record<string, unknown>)
      }
      catch {
        done()
      }
    })
  })
}

/** The process id of her page, or `undefined` when nothing answers or the installed version cannot say. */
async function askStagePid(): Promise<number | undefined> {
  const reply = await ask('stage-process', 2000)
  return typeof reply?.pid === 'number' ? reply.pid : undefined
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { 'seconds': { type: 'string' }, 'pid': { type: 'string' }, 'app': { type: 'string' }, 'rest-fps': { type: 'string' } } })
  const seconds = Number(values.seconds ?? 30)
  if (!(seconds > 0))
    throw new Error('--seconds 要是大于 0 的数。')
  const app = `${values.app ?? 'AIRI.app'}/Contents/`
  const restFps = values['rest-fps']
  if (restFps !== undefined) {
    // She keeps the rate after this run, until her page goes, so that her breathing can be looked at.
    const reply = await ask('rest-fps', 2000, { fps: Number(restFps) })
    if (reply?.ok !== true)
      throw new Error('休息档帧率没有设上。--rest-fps 只能是 30、24 或 20，AIRI 要开着。')
    console.info(`休息档改成 ${restFps} 帧。她的页面重载或 AIRI 重启后回到 30。`)
  }
  const asked = values.pid === undefined ? await askStagePid() : Number(values.pid)

  const look = async () => parsePs((await run('ps', PS_ARGS, { maxBuffer: 16 * 1024 * 1024 })).stdout)
    .filter(sample => sample.command.includes(app))
  const before = await look()
  if (before.length === 0)
    throw new Error(`没有找到 ${app} 的进程。先打开 AIRI。`)
  const from = performance.now()
  console.info(`量 ${seconds} 秒，这段时间别碰她……`)
  const lead = Math.min(ACCOUNT_MS, seconds * 1000)
  await sleep(seconds * 1000 - lead)
  const middle = await look()
  const middleFrom = performance.now()
  // The answer comes when the stage has counted. It is taken after the second look, so that the look is on time.
  const account = ask('stage-stats', ACCOUNT_MS + 10_000)
  await sleep(lead)
  const after = await look()
  const until = performance.now()
  const shares = cpuShares(before, after, until - from).sort((a, b) => b.share - a.share)
  const reply = await account

  const busiest = shares.find(sample => processKind(sample.command) === 'renderer')
  const hers = shares.find(sample => sample.pid === asked) ?? (values.pid === undefined ? busiest : undefined)
  if (!hers)
    throw new Error('没有找到画她的渲染进程。')
  const how = values.pid !== undefined ? '你指定的进程' : hers.pid === asked ? '她自己报的进程号' : '占用最高的渲染进程，当作是她'
  const sum = (kind: string): string => shares.filter(sample => processKind(sample.command) === kind).reduce((total, sample) => total + sample.share, 0).toFixed(1)

  console.info(`\n画她的渲染进程 pid ${hers.pid}（${how}）：${hers.share.toFixed(1)}%`)
  console.info(`GPU 进程：${sum('gpu')}%　主进程：${sum('main')}%`)
  console.info('\n全部渲染进程：')
  for (const sample of shares.filter(sample => processKind(sample.command) === 'renderer'))
    console.info(`  pid ${sample.pid}：${sample.share.toFixed(1)}%`)

  if (reply?.ok !== true || !reply.stats) {
    console.info('\n没拿到她的账单：装着的版本还不会列账，或者她的页面没好。')
    return
  }
  const same = cpuShares(middle, after, until - middleFrom).find(sample => sample.pid === hers.pid)
  if (same)
    console.info(`\n数账单的那 ${(lead / 1000).toFixed(0)} 秒里，这个进程：${same.share.toFixed(1)}%`)
  console.info(stageStatsLines(reply.stats as StageStats).join('\n'))
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})

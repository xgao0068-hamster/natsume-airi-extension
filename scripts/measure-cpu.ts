/**
 * How much processor time and memory the installed app and what belongs to it take now, on the real
 * machine. It reads `ps`, `footprint`, `pmset`, and `sysctl`, and changes nothing but the file of `--json`. Leave her standing and do not touch her for the time of it.
 *
 *   npm run measure:cpu
 *   npm run measure:cpu -- --seconds 60 --pid <renderer pid> --app AIRI.app
 *   npm run measure:cpu -- --json <new file> --compare <older file>     (see docs/measure.md)
 *
 * It asks her which process draws her. An installed version that cannot say so is measured too: then the
 * busiest renderer is taken for hers. In the last 10 seconds it also has her stage count what it does
 * (`stage-stats`), and prints that account beside the share of the same seconds.
 */

import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import type { StageStats } from '../extension/shared/messages'

import { cpuShares, processKind } from './lib/cpu-sample'
import { commitOf, finish, footprintsOf, lookTable, lookTimes, machineModel, powerSource, readOld } from './lib/measure-host'
import { BREATHING, classify, frameFacts, remindersOf, rowLines, rowsOf } from './lib/measure-report'
import { stageStatsLines } from './lib/stage-stats-text'

/** The time that the stage counts for one `stage-stats` question, as `STATS_MEASURE_MS` of the extension. */
const ACCOUNT_MS = 10_000

/** Asks her one question on the control socket. `undefined` when nothing answers in time. */
function ask(type: string, timeoutMs: number): Promise<Record<string, unknown> | undefined> {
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
    socket.on('connect', () => socket.write(`${JSON.stringify({ v: 1, type })}\n`))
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

/** The process id of her page and the names of her background processes. An older version says less. */
async function askProcesses(): Promise<{ pid: number | undefined, named: Map<number, string> }> {
  const reply = await ask('stage-process', 2000)
  const named = new Map<number, string>()
  for (const entry of Array.isArray(reply?.processes) ? reply.processes as { pid?: unknown, name?: unknown }[] : []) {
    if (typeof entry.pid === 'number' && typeof entry.name === 'string' && /^natsume-[a-z-]+$/.test(entry.name))
      named.set(entry.pid, entry.name)
  }
  return { pid: typeof reply?.pid === 'number' ? reply.pid : undefined, named }
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { seconds: { type: 'string' }, pid: { type: 'string' }, app: { type: 'string' }, json: { type: 'string' }, compare: { type: 'string' }, machine: { type: 'string' } } })
  const seconds = Number(values.seconds ?? 30)
  if (!(seconds > 0))
    throw new Error('--seconds 要是大于 0 的数。')
  const app = `${values.app ?? 'AIRI.app'}/Contents/`
  const old = await readOld(values.compare)
  const machine = await machineModel()
  const answer = await askProcesses()
  const asked = values.pid === undefined ? answer.pid : Number(values.pid)

  const before = await lookTimes()
  if (!before.some(sample => sample.command.includes(app)))
    throw new Error(`没有找到 ${app} 的进程。先打开 AIRI。`)
  const from = performance.now()
  console.info(`量 ${seconds} 秒，这段时间别碰她……`)
  const lead = Math.min(ACCOUNT_MS, seconds * 1000)
  await sleep(seconds * 1000 - lead)
  const middle = await lookTimes()
  const middleFrom = performance.now()
  // The answer comes when the stage has counted. It is taken after the second look, so that the look is on time.
  const account = ask('stage-stats', ACCOUNT_MS + 10_000)
  await sleep(lead)
  const after = await lookTimes()
  const until = performance.now()
  const table = await lookTable()
  const shares = cpuShares(before, after, until - from).sort((a, b) => b.share - a.share)
  const reply = await account

  const renderers = shares.filter(sample => sample.command.includes(app) && processKind(sample.command) === 'renderer')
  const hers = shares.find(sample => sample.pid === asked) ?? (values.pid === undefined ? renderers[0] : undefined)
  if (!hers)
    throw new Error('没有找到画她的渲染进程。')
  const how = values.pid !== undefined ? '你指定的进程' : hers.pid === asked ? '她自己报的进程号' : '占用最高的渲染进程，当作是她'

  const nameOf = (pid: number, comm: string, command: string): string | undefined =>
    classify(pid, comm, command, { app, her: hers.pid, named: answer.named })
  const gpus = shares.filter(sample => sample.command.includes(app) && processKind(sample.command) === 'gpu')
  const rows = rowsOf({ before, after, wallMs: until - from, table, footprints: await footprintsOf(gpus.map(sample => sample.pid)), nameOf })
  const stats = reply?.ok === true ? reply.stats as StageStats | undefined : undefined

  console.info(`\n画她的渲染进程 pid ${hers.pid}（${how}）`)
  console.info('\n各进程（处理器占单核、内存）：')
  console.info(rowLines(rows).join('\n'))
  console.info('\n全部渲染进程：')
  for (const sample of renderers)
    console.info(`  pid ${sample.pid}：${sample.share.toFixed(1)}%`)

  if (!stats) {
    console.info('\n没拿到她的账单：装着的版本还不会列账，或者她的页面没好。')
  }
  else {
    const same = cpuShares(middle, after, until - middleFrom).find(sample => sample.pid === hers.pid)
    if (same)
      console.info(`\n数账单的那 ${(lead / 1000).toFixed(0)} 秒里，这个进程：${same.share.toFixed(1)}%`)
    console.info(stageStatsLines(stats).join('\n'))
  }
  for (const reminder of remindersOf({ shares, table, app }))
    console.info(`\n提醒：${reminder}`)

  await finish({
    version: 1,
    tool: 'measure:cpu',
    meta: {
      machine,
      label: values.machine ?? null,
      hertz: stats?.hertz ?? null,
      power: await powerSource(),
      commit: await commitOf(join(dirname(fileURLToPath(import.meta.url)), '..')),
      time: new Date().toISOString(),
      seconds,
      scale: null,
    },
    sections: [{ name: BREATHING, ...frameFacts(stats), processes: rows }],
  }, old, values.json)
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})

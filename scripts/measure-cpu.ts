/**
 * How much processor time the installed app takes now, on the real machine. It reads `ps` and changes
 * nothing. Leave her standing and do not touch her for the time of it.
 *
 *   npm run measure:cpu
 *   npm run measure:cpu -- --seconds 60 --pid <renderer pid> --app AIRI.app
 *
 * It asks her which process draws her. An installed version that cannot say so is measured too: then the
 * busiest renderer is taken for hers.
 */

import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs, promisify } from 'node:util'

import { cpuShares, parsePs, processKind, PS_ARGS } from './lib/cpu-sample'

const run = promisify(execFile)

/** The process id of her page, or `undefined` when nothing answers or the installed version cannot say. */
function askStagePid(): Promise<number | undefined> {
  const path = join(homedir(), 'Library', 'Application Support', 'natsume', 'natsume.sock')
  return new Promise((resolve) => {
    const socket = createConnection(path)
    let text = ''
    const done = (pid?: number): void => {
      socket.destroy()
      resolve(pid)
    }
    socket.setTimeout(2000, () => done())
    socket.on('error', () => done())
    socket.on('connect', () => socket.write(`${JSON.stringify({ v: 1, type: 'stage-process' })}\n`))
    socket.on('data', (data) => {
      text += data.toString('utf8')
      if (!text.includes('\n'))
        return
      try {
        const reply = JSON.parse(text.slice(0, text.indexOf('\n'))) as { pid?: unknown }
        done(typeof reply.pid === 'number' ? reply.pid : undefined)
      }
      catch {
        done()
      }
    })
  })
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { seconds: { type: 'string' }, pid: { type: 'string' }, app: { type: 'string' } } })
  const seconds = Number(values.seconds ?? 30)
  if (!(seconds > 0))
    throw new Error('--seconds 要是大于 0 的数。')
  const app = `${values.app ?? 'AIRI.app'}/Contents/`
  const asked = values.pid === undefined ? await askStagePid() : Number(values.pid)

  const look = async () => parsePs((await run('ps', PS_ARGS, { maxBuffer: 16 * 1024 * 1024 })).stdout)
    .filter(sample => sample.command.includes(app))
  const before = await look()
  if (before.length === 0)
    throw new Error(`没有找到 ${app} 的进程。先打开 AIRI。`)
  const from = performance.now()
  console.info(`量 ${seconds} 秒，这段时间别碰她……`)
  await sleep(seconds * 1000)
  const after = await look()
  const shares = cpuShares(before, after, performance.now() - from).sort((a, b) => b.share - a.share)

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
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})

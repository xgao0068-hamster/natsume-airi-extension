import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

import { expect, it } from 'vitest'

// Each worker loads its own copy of the command. Advance the waiter's poll by
// message so this test needs neither a real timeout nor an extension host.
const command = `
  require('tsx/cjs')
  const { parentPort: port, workerData: data } = require('node:worker_threads')
  const { nodeLockFs, processIsAlive } = require(data.lib + '/lock-node.ts')
  const { runAsk } = require(data.lib + '/session.ts')
  let sent = 0
  let queued = 0
  let now = 0
  const clock = {
    now: () => now,
    setTimeout(wake, ms) {
      port.once('message', () => { now += ms; wake() })
      port.postMessage({ ms, sent, queued })
    },
    clearTimeout() {},
  }
  runAsk('fixture', {
    clock,
    lock: { path: data.path, pid: process.pid, fs: nodeLockFs, isAlive: processIsAlive },
    resolveToken: async () => ({ token: 'fixture' }),
    channel: {},
    async ask() {
      sent++
      if (data.hold) {
        port.postMessage({ sent, pid: process.pid })
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
      }
      return { text: 'answer', parts: 1, confirmed: true }
    },
  }, { onPhase: phase => { if (phase === 'queued') queued++ } })
    .then(() => port.postMessage({ sent, queued, pid: process.pid }))
`

it('recovers on the next poll after a suspended worker terminates in the same host', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'ask-worker-'))
  const path = join(folder, 'ask.lock')
  const lib = fileURLToPath(new URL('.', import.meta.url))
  const start = (hold: boolean) => new Worker(command, {
    eval: true, execArgv: [], workerData: { path, lib, hold },
  })
  const first = start(true)
  let second: Worker | undefined
  try {
    expect(await once(first, 'message')).toEqual([{ sent: 1, pid: process.pid }])
    second = start(false)
    const waiting = [{ ms: 250, sent: 0, queued: 1 }]
    expect(await once(second, 'message')).toEqual(waiting)
    second.postMessage('poll')
    expect(await once(second, 'message')).toEqual(waiting)
    await first.terminate()
    second.postMessage('poll')
    expect(await once(second, 'message')).toEqual([{ sent: 1, queued: 1, pid: process.pid }])
    expect(await readdir(folder)).toEqual([])
  }
  finally {
    await first.terminate()
    await second?.terminate()
    await rm(folder, { recursive: true, force: true })
  }
})

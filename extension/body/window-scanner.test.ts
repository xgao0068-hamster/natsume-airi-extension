import type { WindowSnapshot } from './window-scanner'

import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startBody } from './process'
import { startWindowScanner, windowSnapshotChannel } from './window-scanner'

const front = { id: 1, pid: 10, layer: 0, x: -12, y: 34, w: 300, h: 200 }
const back = { ...front, id: 2, layer: -1 }
const cleanup: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse())
    await dispose()
})

async function fixture(behavior: string) {
  const directory = await mkdtemp(join(tmpdir(), 'window-scanner-test-'))
  cleanup.push(() => rm(directory, { force: true, recursive: true }))
  const executable = join(directory, 'window-helper')
  await writeFile(executable, `#!/usr/bin/env node
    const readline = require('node:readline')
    const fs = require('node:fs')
    const { join } = require('node:path')
    const directory = __dirname
    const front = ${JSON.stringify(front)}
    const back = ${JSON.stringify(back)}
    function write(windows) {
      process.stdout.write(JSON.stringify(windows) + '\\n')
    }
    ${behavior}
  `, { mode: 0o755 })
  return executable
}

describe('window snapshots', () => {
  it('accepts only numeric geometry, layer and IDs and rejects extra fields', () => {
    expect(windowSnapshotChannel.parse(JSON.stringify([front, back]))).toEqual({ ok: true, value: [front, back] })
    expect(windowSnapshotChannel.parse([{ ...front, title: 'example' }])).toMatchObject({ ok: false })
    expect(windowSnapshotChannel.parse([{ ...front, ownerName: 'example' }])).toMatchObject({ ok: false })
    expect(windowSnapshotChannel.parse([{ ...front, x: Infinity }])).toMatchObject({ ok: false })
    expect(windowSnapshotChannel.parse([{ ...front, w: 0 }])).toMatchObject({ ok: false })
    expect(windowSnapshotChannel.parse(Array.from({ length: 513 }, () => front))).toMatchObject({ ok: false })
    expect(windowSnapshotChannel.parse(' '.repeat(128 * 1024 + 1))).toMatchObject({ ok: false, reason: 'too-large' })
  })

  it('publishes the first snapshot, a new stacking order, moved bounds, and an empty list once each', async () => {
    const executable = await fixture(`
      const snapshots = [[front, back], null, [front, back], [back, front], [back, {...front, x: 0}], []]
      let index = 0
      readline.createInterface({ input: process.stdin }).on('line', () => {
        const next = snapshots[Math.min(index++, snapshots.length - 1)]
        if (next === null) process.stdout.write('\\n')
        else write(next)
      })
    `)
    const publish = vi.fn<(windows: WindowSnapshot) => void>()
    const fault = vi.fn()
    const scanner = startWindowScanner(executable, publish, fault)
    cleanup.push(scanner.stop)
    scanner.setRate(60)
    // A busy machine needs more than the default second to start the helper.
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(4), { timeout: 5000 })
    expect(publish.mock.calls).toEqual([
      [[front, back]],
      [[back, front]],
      [[back, { ...front, x: 0 }]],
      [[]],
    ])
    expect(fault).not.toHaveBeenCalled()
  }, 10_000)

  it('looks at once when it is poked, out of its turn (PRO-1262)', async () => {
    const executable = await fixture(`
      let count = 0
      readline.createInterface({ input: process.stdin }).on('line', () => {
        count += 1
        write([{ ...front, x: count }])
      })
    `)
    // Every answer differs, so every look is told.
    const told: number[] = []
    let poked: number | undefined
    const scanner = startWindowScanner(executable, () => {
      const now = performance.now()
      const gap = now - (told.at(-1) ?? -Infinity)
      told.push(now)
      // A helper that was slow to start is followed up at once. A look that came in its turn, 200 ms after
      // the one before, is waited for: the next one of the cadence is then 200 ms away.
      if (poked === undefined && gap > 150 && gap < 250) {
        poked = told.length
        // Once the scanner has planned the next look.
        setImmediate(() => scanner.poke())
      }
    }, vi.fn())
    cleanup.push(scanner.stop)
    await vi.waitFor(() => expect(poked !== undefined && told.length > poked).toBe(true), { timeout: 5000, interval: 2 })
    expect(told[poked!]! - told[poked! - 1]!).toBeLessThan(150)
  }, 10_000)

  it.each([
    ['exited', 'process.exit(1)'],
    ['stalled', 'return'],
    ['invalid', 'write([{ ...front, title: "example" }])'],
  ])('restarts a helper that %s', async (_failure, action) => {
    const executable = await fixture(`
      const marker = join(directory, 'started')
      const failed = !fs.existsSync(marker)
      fs.writeFileSync(marker, '')
      readline.createInterface({ input: process.stdin }).on('line', () => {
        if (failed) {
          ${action}
          return
        }
        write([front])
      })
    `)
    const publish = vi.fn<(windows: WindowSnapshot) => void>()
    const fault = vi.fn()
    const scanner = startWindowScanner(executable, publish, fault)
    cleanup.push(scanner.stop)
    await vi.waitFor(() => expect(publish).toHaveBeenCalledExactlyOnceWith([front]), { timeout: 3000 })
    expect(fault).toHaveBeenCalledTimes(1)
  })

  it('keeps geometry local and continues heartbeat after the home command', async () => {
    const executable = await fixture(`
      readline.createInterface({ input: process.stdin }).on('line', () => write([front]))
    `)
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
    const body = startBody(port, executable)
    cleanup.push(body.stop)
    port.emit('message', { data: { v: 1, type: 'body.configure', tickHz: 60 } })
    await vi.waitFor(() => expect(body.windows).toEqual([front]))
    port.emit('message', { data: { v: 1, type: 'body.stop' } })
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledWith({ v: 1, type: 'body.heartbeat', seq: 1 }))
    expect(port.postMessage.mock.calls.every(([message]) => message.type === 'body.heartbeat')).toBe(true)
  })

  it('keeps the input panel off screen until the current stage appears in a snapshot', async () => {
    const executable = await fixture('')
    const directory = dirname(executable)
    const log = join(directory, 'updates')
    await writeFile(log, '')
    await writeFile(join(directory, 'natsume-input'), `#!/usr/bin/env node
      const { appendFileSync } = require('node:fs')
      const { join } = require('node:path')
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        appendFileSync(join(__dirname, 'updates'), line + '\\n')
      })
    `, { mode: 0o755 })
    let publish: (windows: WindowSnapshot) => void = () => {}
    let fail = () => {}
    const scan: typeof startWindowScanner = (_executable, onChange, onFault) => {
      publish = onChange
      fail = onFault
      return { setRate: () => {}, poke: () => {}, stop: () => {} }
    }
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
    const body = startBody(port, executable, scan)
    cleanup.push(body.stop)
    const bounds = { x: 20, y: 30, width: 360, height: 520 }
    const request = { v: 1, type: 'body.input-panel', windowId: front.id, ignore: false }
    const send = (data: object) => port.emit('message', { data: { ...request, ...data } })
    const hidden = { ...request, ignore: true }
    const shown = { ...request, bounds }
    const expectUpdates = async (...expected: object[]) => {
      await vi.waitFor(async () => {
        const lines = (await readFile(log, 'utf8')).trim().split('\n').filter(Boolean)
        expect(lines.map(line => JSON.parse(line))).toEqual(expected)
      })
    }

    send({ bounds })
    await expectUpdates(hidden)
    publish([back])
    publish([front, back])
    await expectUpdates(hidden, shown)
    publish([{ ...front, x: 42 }, back])
    publish([back])
    await expectUpdates(hidden, shown, hidden)
    const moved = { ...bounds, x: 50 }
    send({ bounds: moved })
    publish([front])
    await expectUpdates(hidden, shown, hidden, hidden, { ...shown, bounds: moved })
    fail()
    publish([front])
    await expectUpdates(hidden, shown, hidden, hidden, { ...shown, bounds: moved }, hidden, { ...shown, bounds: moved })

    send({ windowId: back.id, bounds })
    publish([front])
    publish([back])
    send({ windowId: back.id })
    publish([])
    publish([back])
    await expectUpdates(
      hidden, shown, hidden, hidden, { ...shown, bounds: moved }, hidden, { ...shown, bounds: moved },
      { ...hidden, windowId: back.id }, { ...shown, windowId: back.id }, { ...hidden, windowId: back.id },
    )
  })

  it('forgets the windows when the scanner fails, and takes her from a window to the Dock edge', () => {
    let publish: (windows: WindowSnapshot) => void = () => {}
    let fail: () => void = () => {}
    const scan: typeof startWindowScanner = (_executable, onChange, onFault) => {
      publish = onChange
      fail = onFault
      return { setRate: () => {}, poke: () => {}, stop: () => {} }
    }
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
    const body = startBody(port, 'window-helper', scan)
    cleanup.push(body.stop)
    const send = (data: Record<string, unknown>) => port.emit('message', { data: { v: 1, ...data } })
    const lastFrame = () => port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === 'body.frame').at(-1)
    send({
      type: 'body.world',
      workArea: { x: 0, y: 25, width: 1440, height: 875 },
      windowWidth: 200,
      windowHeight: 300,
      windowX: 1000,
      windowY: 380,
      figure: { x: 40, y: 60, width: 120, height: 238 },
    })
    publish([{ id: 4, pid: 40, layer: 0, x: 400, y: 500, w: 600, h: 300 }])
    send({ type: 'body.grab', x: 700, y: 300 })
    send({ type: 'body.release', vx: 0, vy: 0, windowX: 600, windowY: 202 })
    expect(lastFrame()).toMatchObject({ standingOn: { kind: 'window', windowId: 4 } })
    fail()
    expect(body.windows).toBeUndefined()
    expect(lastFrame()).toMatchObject({ standingOn: { kind: 'dock' }, y: 602 })
  })
})

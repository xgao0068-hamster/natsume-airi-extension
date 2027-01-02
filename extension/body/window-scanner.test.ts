import type { WindowSnapshot } from './window-scanner'

import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { startBody } from './process'
import { startWindowScanner, windowSnapshotChannel } from './window-scanner'

const front = { id: 1, pid: 10, layer: 0, x: -12, y: 34, w: 300, h: 200 }
const back = { ...front, id: 2, layer: -1 }
/** A line of the helper. */
const scanLine = (windows: object[], down = false, closed: number[] = []) => JSON.stringify({ closed, down, windows })
const cleanup: Array<() => void | Promise<void>> = []

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse())
    await dispose()
})

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return { ...actual, spawn: vi.fn(actual.spawn) }
})

function simulateHelper(failure: 'throw' | 'spawn' | 'exit' | 'stall' | 'invalid' | 'one frame' | 'no pipes' | number) {
  vi.useFakeTimers({ now: 0 })
  vi.spyOn(performance, 'now').mockImplementation(Date.now)
  cleanup.push(() => {
    vi.mocked(spawn).mockReset()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })
  const starts: number[] = []
  const requests: number[] = []
  let live = 0
  let peak = 0
  let healthy = false
  let current: ReturnType<typeof launch>
  function launch() {
    starts.push(Date.now())
    if (!healthy && failure === 'throw')
      throw new Error('spawn failed')
    const missing = !healthy && failure === 'no pipes'
    if (!missing)
      peak = Math.max(peak, ++live)
    const stdout = new EventEmitter()
    const reply = (line: string) => stdout.emit('data', Buffer.from(line + '\n'))
    let frames = 0
    let first = true
    const stdin = Object.assign(new EventEmitter(), {
      write() {
        requests.push(Date.now())
        if (healthy) {
          reply(first ? scanLine([front]) : '')
          first = false
        }
        else if (typeof failure === 'number') {
          reply(frames++ ? '' : scanLine([back]))
          if (frames === failure)
            close()
        }
        else if (failure === 'invalid') {
          reply('invalid')
        }
        else if (failure !== 'stall') {
          if (failure === 'spawn')
            child.emit('error', new Error('spawn failed'))
          if (failure === 'one frame')
            reply(scanLine([back]))
          close()
        }
      },
    })
    function close() {
      live--
      child.emit('close')
    }
    const child = Object.assign(new EventEmitter(), {
      stdin, stdout, close, reply, killed: false,
      kill() {
        if (missing)
          return false
        child.killed = true
        close()
        return true
      },
    })
    if (missing) {
      Object.assign(child, { stdin: undefined, stdout: undefined })
      setTimeout(() => child.emit('error', new Error('spawn failed')), 1)
      setTimeout(() => child.emit('close'), 500)
    }
    current = child
    return child
  }
  vi.mocked(spawn).mockImplementation(launch as unknown as typeof spawn)
  return {
    starts, requests,
    recover() { healthy = true },
    child: () => current,
    count: () => ({ live, peak }),
  }
}

function simulate(failure: Parameters<typeof simulateHelper>[0]) {
  const helper = simulateHelper(failure)
  const publish = vi.fn((_windows: WindowSnapshot, _down: boolean, _closed: readonly number[]) => Date.now())
  const fault = vi.fn(() => Date.now())
  const scanner = startWindowScanner('window-helper', publish, fault)
  cleanup.push(scanner.stop)
  return { ...helper, scanner, publish, fault }
}

describe('scanner retry timing', () => {
  it.each(['throw', 'spawn', 'exit', 'stall', 'invalid', 'one frame'] as const)('bounds retries after %s and recovers automatically', (failure) => {
    const sim = simulate(failure)
    const duration = failure === 'stall' ? 750 : 0
    vi.advanceTimersByTime(30_000)
    const attempts = sim.starts.length
    sim.recover()
    vi.advanceTimersByTime(5_200)
    const recoveredAt = sim.starts[attempts]!
    expect(attempts).toBe(failure === 'stall' ? 9 : 10)
    expect(attempts).toBeLessThanOrEqual(12)
    const waits = sim.starts.slice(1, attempts + 1).map((at, i) => at - sim.starts[i]! - duration)
    expect(waits).toEqual(waits.map((_, i) => Math.min(200 * 2 ** i, 5000)))
    expect(recoveredAt - 30_000).toBeLessThanOrEqual(5000)
    expect(sim.count()).toEqual({ live: 1, peak: 1 })
    expect(sim.fault).toHaveBeenCalledTimes(1)
    // The initial process may publish before its first failure.
    expect(sim.publish.mock.calls).toEqual(failure === 'one frame' ? [[[back], false, []], [[front], false, []]] : [[[front], false, []]])
    expect(sim.publish.mock.results.at(-1)?.value).toBe(recoveredAt + 200)
    sim.child().close()
    vi.advanceTimersByTime(200)
    expect(sim.starts.at(-1)).toBe(35_400)
    expect(sim.fault).toHaveBeenCalledTimes(2)
  })

  it.each([5, 60])('reports one restart to the parent until stable recovery at %i Hz', (hz) => {
    const sim = simulateHelper(2)
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
    const body = startBody(port, 'window-helper')
    cleanup.push(body.stop)
    port.emit('message', { data: { v: 1, type: 'body.configure', tickHz: hz } })
    const faults = () => port.postMessage.mock.calls.filter(([message]) =>
      message.type === 'body.fault' && message.message === 'window-scan-restarting')

    vi.advanceTimersByTime(30_000)
    expect(sim.starts).toHaveLength(10)
    expect(body.windows).toBeUndefined()
    expect(faults()).toHaveLength(1)
    sim.recover()
    vi.advanceTimersByTime(6200)
    expect(body.windows).toEqual([front])
    sim.child().close()
    expect(body.windows).toBeUndefined()
    expect(faults()).toHaveLength(2)
  })

  it.each([[5, 2], [60, 2], [60, 12]])('backs off at %i Hz when each helper exits after %i replies', (hz, frames) => {
    const sim = simulate(frames)
    sim.scanner.setRate(hz)
    vi.advanceTimersByTime(30_000)
    expect(sim.starts).toHaveLength(10)
    expect(sim.starts.length).toBeLessThanOrEqual(12)
    expect(sim.count()).toEqual({ live: 0, peak: 1 })
    expect(sim.publish).toHaveBeenCalledTimes(sim.starts.length)
    expect(sim.fault).toHaveBeenCalledTimes(sim.starts.length)
    for (const [i, at] of sim.starts.entries()) {
      expect(sim.publish.mock.results[i]?.value).toBe(at + (i ? Math.ceil(1000 / hz) : 0))
      expect(sim.fault.mock.results[i]?.value).toBe(at + Math.ceil((frames - 1) * 1000 / hz))
      expect(sim.fault.mock.invocationCallOrder[i]).toBeGreaterThan(sim.publish.mock.invocationCallOrder[i]!)
    }
    sim.recover()
    vi.advanceTimersByTime(6200)
    sim.child().close()
    vi.advanceTimersByTime(200)
    expect(sim.starts.at(-1)).toBe(36_400)
  })

  it.each([5, 60])('resets only after a full second of replies at %i Hz', (hz) => {
    const sim = simulate('exit')
    sim.scanner.setRate(hz)
    sim.recover()
    vi.advanceTimersByTime(200 + 999)
    sim.child().close()
    vi.advanceTimersByTime(400)
    expect(sim.starts).toEqual([0, 200, 1599])
    expect(sim.fault).toHaveBeenLastCalledWith(false)
    vi.advanceTimersByTime(1000)
    sim.scanner.poke()
    sim.child().close()
    vi.advanceTimersByTime(200)
    expect(sim.starts.at(-1)).toBe(2799)
    expect(sim.fault).toHaveBeenLastCalledWith(true)
  })

  it('ignores a failed spawn without pipes if stopped before its error', () => {
    const sim = simulate('no pipes')
    sim.scanner.stop()
    vi.advanceTimersByTime(1000)
    expect(sim.starts).toEqual([0])
    expect(sim.fault).not.toHaveBeenCalled()
    expect(sim.count().live).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('handles missing pipes and a late close after a failed spawn', () => {
    const sim = simulate('no pipes')
    sim.scanner.poke()
    sim.scanner.setRate(60)
    sim.recover()
    vi.advanceTimersByTime(1000)
    expect(sim.starts).toEqual([0, 201])
    expect(sim.fault).toHaveBeenCalledTimes(1)
    expect(sim.publish).toHaveBeenCalledExactlyOnceWith([front], false, [])
    sim.scanner.stop()
    expect(sim.count().live).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores stale events during recovery and after stop', () => {
    const sim = simulate('exit')
    const old = sim.child()
    sim.recover()
    vi.advanceTimersByTime(200)
    old.reply(scanLine([back]))
    old.emit('close')
    vi.advanceTimersByTime(200)
    expect(sim.publish).toHaveBeenCalledExactlyOnceWith([front], false, [])
    sim.scanner.stop()
    sim.child().reply(scanLine([]))
    sim.child().emit('close')
    vi.advanceTimersByTime(10_000)
    expect(sim.starts).toEqual([0, 200])
    expect(sim.publish).toHaveBeenCalledTimes(1)
    expect(sim.fault).toHaveBeenCalledTimes(1)
    expect(sim.count().live).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops during an unanswered request without reporting the resulting close', () => {
    const sim = simulate('stall')
    vi.advanceTimersByTime(749)
    sim.scanner.stop()
    sim.child().reply(scanLine([]))
    vi.advanceTimersByTime(30_000)
    expect(sim.starts).toEqual([0])
    expect(sim.count().live).toBe(0)
    expect(sim.fault).not.toHaveBeenCalled()
    expect(sim.publish).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a pending retry even when poked or reconfigured', () => {
    const sim = simulate('exit')
    vi.advanceTimersByTime(10_000)
    const attempts = sim.starts.length
    sim.scanner.poke()
    sim.scanner.setRate(60)
    sim.scanner.stop()
    vi.advanceTimersByTime(30_000)
    expect(sim.starts).toHaveLength(attempts)
    expect(sim.count().live).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([5, 60])('keeps sampling at %i Hz after recovery', (hz) => {
    const sim = simulate('exit')
    sim.scanner.setRate(hz)
    sim.recover()
    vi.advanceTimersByTime(1199)
    expect(sim.requests.filter(at => at >= 200)).toHaveLength(hz)
  })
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
    function write(windows, down = false, closed = []) {
      process.stdout.write(JSON.stringify({ closed, down, windows }) + '\\n')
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

  it('publishes the first snapshot, a new stacking order, moved bounds, a press, a release, and closed windows once each', async () => {
    const executable = await fixture(`
      const moved = [back, {...front, x: 0}]
      const snapshots = [[[front, back]], null, [[front, back]], [[back, front]], [moved], [moved, true], [moved], [[], false, [1, 2]]]
      let index = 0
      readline.createInterface({ input: process.stdin }).on('line', () => {
        const next = snapshots[Math.min(index++, snapshots.length - 1)]
        if (next === null) process.stdout.write('\\n')
        else write(...next)
      })
    `)
    const publish = vi.fn<(windows: WindowSnapshot, down: boolean, closed: readonly number[]) => void>()
    const fault = vi.fn()
    const scanner = startWindowScanner(executable, publish, fault)
    cleanup.push(scanner.stop)
    scanner.setRate(60)
    // A busy machine needs more than the default second to start the helper.
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(6), { timeout: 5000 })
    const moved = [back, { ...front, x: 0 }]
    expect(publish.mock.calls).toEqual([
      [[front, back], false, []],
      [[back, front], false, []],
      [moved, false, []],
      [moved, true, []],
      [moved, false, []],
      [[], false, [1, 2]],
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
    const publish = vi.fn<(windows: WindowSnapshot, down: boolean, closed: readonly number[]) => void>()
    const fault = vi.fn()
    const scanner = startWindowScanner(executable, publish, fault)
    cleanup.push(scanner.stop)
    await vi.waitFor(() => expect(publish).toHaveBeenCalledExactlyOnceWith([front], false, []), { timeout: 3000 })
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
    let fail: (reportRestart: boolean) => void = () => {}
    const scan: typeof startWindowScanner = (_executable, onChange, onFault) => {
      publish = windows => onChange(windows, false, [])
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
    fail(false)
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

  it('takes from the input helper that an application is hidden, and says so with the fall', async () => {
    const executable = await fixture('')
    await writeFile(join(dirname(executable), 'natsume-input'), `#!/usr/bin/env node
      const { writeFileSync } = require('node:fs')
      const { join } = require('node:path')
      require('node:readline').createInterface({ input: process.stdin }).on('line', () => {
        process.stdout.write('{"type":"app-hidden","pid":40,"hidden":true}\\n', () => writeFileSync(join(__dirname, 'told'), ''))
      })
    `, { mode: 0o755 })
    let publish: (windows: WindowSnapshot) => void = () => {}
    const scan: typeof startWindowScanner = (_executable, onChange) => {
      publish = windows => onChange(windows, false, [])
      return { setRate: () => {}, poke: () => {}, stop: () => {} }
    }
    const port = Object.assign(new EventEmitter(), { postMessage: vi.fn() })
    const body = startBody(port, executable, scan)
    cleanup.push(body.stop)
    const send = (data: Record<string, unknown>) => port.emit('message', { data: { v: 1, ...data } })
    const frames = () => port.postMessage.mock.calls.map(([message]) => message).filter(message => message.type === 'body.frame')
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
    send({ type: 'body.input-panel', windowId: 1, ignore: true })
    // The helper has written its line. A moment later the body has read it.
    await vi.waitFor(() => readFile(join(dirname(executable), 'told')), { timeout: 5000 })
    await new Promise(resolve => setTimeout(resolve, 100))
    publish([])
    await vi.waitFor(() => expect(frames().map(frame => frame.fell).filter(Boolean)).toEqual(['app-hidden']), { timeout: 3000 })
    expect(frames().flatMap(frame => frame.events)).not.toContain('say-close')
  }, 10_000)

  it('forgets the windows when the scanner fails, and takes her from a window to the Dock edge', () => {
    let publish: (windows: WindowSnapshot) => void = () => {}
    let fail: (reportRestart: boolean) => void = () => {}
    const scan: typeof startWindowScanner = (_executable, onChange, onFault) => {
      publish = windows => onChange(windows, false, [])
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
    const ledge = { id: 4, pid: 40, layer: 0, x: 400, y: 500, w: 600, h: 300 }
    publish([ledge])
    send({ type: 'body.grab', x: 700, y: 300 })
    send({ type: 'body.release', vx: 0, vy: 0, windowX: 600, windowY: 202 })
    expect(lastFrame()).toMatchObject({ standingOn: { kind: 'window', windowId: 4 } })
    fail(true)
    expect(body.windows).toBeUndefined()
    expect(lastFrame()).toMatchObject({ standingOn: { kind: 'dock' }, y: 602 })
    publish([ledge])
    send({ type: 'body.grab', x: 700, y: 300 })
    send({ type: 'body.release', vx: 0, vy: 0, windowX: 600, windowY: 202 })
    expect(lastFrame()).toMatchObject({ standingOn: { kind: 'window', windowId: 4 } })
    fail(false)
    expect(body.windows).toBeUndefined()
    expect(lastFrame()).toMatchObject({ standingOn: { kind: 'dock' }, y: 602 })
  })
})

import { chmod, link, mkdir, mkdtemp, open, readFile, readdir, rm, stat, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { localLog, logsDirectory } from './local-log'
import { logLine } from './ports'
import { FakeClock, MemoryLogger } from './test-support'
import { VoiceSupervisor } from './voice-child'

let home: string
let dir: string
let path: string
let archive: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'extension-events-'))
  dir = join(home, 'Library', 'Logs', 'zhimo-natsume')
  path = join(dir, 'extension.log')
  archive = join(dir, 'extension.previous.log')
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  await rm(home, { recursive: true, force: true })
})

describe('local extension log', () => {
  it('keeps a stable connection idle and records a short outage in full', async () => {
    vi.useFakeTimers()
    const batches: string[] = []
    const log = localLog(home, new MemoryLogger(), async (_, batch) => { batches.push(batch) })
    log.save(logLine('channel-ready'))
    await vi.advanceTimersByTimeAsync(5000)
    log.save(logLine('channel-disconnected', { cause: 'closed' }))
    await vi.advanceTimersByTimeAsync(1000)
    log.save(logLine('channel-ready'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(vi.getTimerCount()).toBe(0)
    expect(batches.join('').trim().split('\n').map(line => line.split('] ')[1])).toEqual([
      'channel-ready', 'channel-disconnected cause=closed', 'channel-ready',
    ])
  })

  it('keeps fixed rendering faults without native error text', async () => {
    const log = localLog(home, new MemoryLogger())
    const names = ['drawn-face-failed', 'hair-paint-failed', 'hair-paint-unread', 'hair-paint-unfit', 'refine-failed', 'air-failed']
    for (const name of names)
      log.save(logLine('stage-fault', { name, detail: 'EXAMPLE-private' }))
    await log.flush()
    const lines = (await readFile(path, 'utf8')).trim().split('\n').slice(1)
    expect(lines.map(line => line.split('] ')[1])).toEqual(names.map(name => 'stage-fault name=' + name))
  })

  it('keeps the lines of the self-check with what each item affects, and no other words', async () => {
    const log = localLog(home, new MemoryLogger())
    log.save(logLine('airi-check', { item: 'chat-state', state: 'mismatch', affects: 'ask-state' }))
    log.save(logLine('airi-check', { item: 'voice-setting', state: 'mismatch', affects: 'reading' }))
    log.save(logLine('airi-check', { item: 'chat-state', state: 'ok' }))
    log.save(logLine('airi-check', { item: 'chat-state', state: 'mismatch', affects: 'EXAMPLE-private' }))
    log.save(logLine('airi-check', { item: 'EXAMPLE-private', state: 'ok' }))
    await log.flush()
    const lines = (await readFile(path, 'utf8')).trim().split('\n').slice(1)
    expect(lines.map(line => line.split('] ')[1])).toEqual([
      'airi-check item=chat-state state=mismatch affects=ask-state',
      'airi-check item=voice-setting state=mismatch affects=reading',
      'airi-check item=chat-state state=ok',
    ])
  })

  it.each(['settled', 'shutdown'])('bounds two minutes of channel flapping and keeps the last recovery (%s)', async (end) => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const batches: string[] = []
    const log = localLog(home, new MemoryLogger(), async (_, batch) => { batches.push(batch) })
    for (let i = 0; i < 240; i++) {
      log.save(i % 2 ? logLine('channel-ready') : logLine('channel-disconnected', { cause: 'closed', detail: 'EXAMPLE-private' }))
      await vi.advanceTimersByTimeAsync(500)
    }
    if (end === 'shutdown')
      log.save(logLine('extension-stop'))
    else {
      await vi.advanceTimersByTimeAsync(30_000)
      expect(batches.at(-1)).toContain('channel-summary count=57 state=ready')
    }
    await log.flush()
    const lines = batches.join('').trim().split('\n').map(line => line.split('] ')[1])
    if (end === 'shutdown')
      expect(lines.pop()).toBe('extension-stop')
    expect(lines).toHaveLength(7)
    expect(lines.slice(0, 3)).toEqual(['channel-disconnected cause=closed', 'channel-ready', 'channel-disconnected cause=closed'])
    expect(lines.at(-1)).toBe('channel-summary count=57 state=ready')
    expect(lines.slice(3).reduce((sum, line) => sum + Number(line?.match(/count=(\d+)/)?.[1]), 0)).toBe(237)
    expect(batches.join('')).not.toContain('EXAMPLE-private')
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(batches.join('').trim().split('\n')).toHaveLength(end === 'shutdown' ? 8 : 7)
  })

  it('keeps state changes across a quick recovery while suppressing repeated errors', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const log = localLog(home, new MemoryLogger())
    const restart = logLine('body-restarting', { failures: 1, cause: 'heartbeat' })
    vi.setSystemTime(0)
    log.save(logLine('channel-ready'))
    log.save(restart)
    vi.setSystemTime(5000)
    log.save(logLine('channel-disconnected', { cause: 'closed' }))
    vi.setSystemTime(6000)
    log.save(logLine('channel-ready'))
    vi.setSystemTime(11000)
    log.save(logLine('body-stable'))
    vi.setSystemTime(15000)
    log.save(restart)
    for (const event of ['listen-taken', 'listen-handed-back', 'listen-taken'])
      log.save(logLine(event))
    for (const event of ['listen-listen.start', 'listen-listen.stop', 'listen-listen.start'])
      log.logger.info(logLine(event), event)
    for (let i = 0; i < 30; i++)
      log.save(logLine('stage-fault', { name: 'gesture-failed' }))
    await log.flush()
    const lines = (await readFile(path, 'utf8')).trim().split('\n').slice(1)
    expect(lines.map(line => line.split('] ')[1])).toEqual([
      'channel-ready', 'body-restarting failures=1 cause=heartbeat',
      'channel-disconnected cause=closed', 'channel-ready',
      'body-stable', 'body-restarting failures=1 cause=heartbeat',
      'listen-taken', 'listen-handed-back', 'listen-taken',
      'listen-listen.start', 'listen-listen.stop', 'listen-listen.start',
      'stage-fault name=gesture-failed',
    ])
  })

  it.each(['', '# natsu'])('recovers after an interrupted first write of "%s"', async (partial) => {
    const probe = await open(join(home, 'probe'), 'w')
    const prototype = Object.getPrototypeOf(probe) as typeof probe
    await probe.close()
    vi.spyOn(prototype, 'writeFile').mockImplementationOnce(async function (this: typeof probe) {
      await this.write(partial)
      throw new Error('EXAMPLE-private')
    })
    const output = new MemoryLogger()
    const log = localLog(home, output)
    log.save(logLine('extension-start'))
    await log.flush()
    expect(await readdir(dir)).toEqual([])
    log.save(logLine('extension-start'))
    await log.flush()
    expect(await readFile(path, 'utf8')).toMatch(/^# natsume extension events v1\n.*extension-start\n$/)
    expect(output.lines).toEqual(['[natsume] local-log-write-failed'])
  })

  it('does not replace a link created during initialization', async () => {
    const probe = await open(join(home, 'probe'), 'w')
    const prototype = Object.getPrototypeOf(probe) as typeof probe
    await probe.close()
    const target = join(home, 'target')
    await writeFile(target, 'old')
    const original = prototype.writeFile
    vi.spyOn(prototype, 'writeFile').mockImplementationOnce(async function (this: typeof probe, data) {
      await original.call(this, data)
      await symlink(target, path)
    })
    const log = localLog(home, new MemoryLogger())
    log.save(logLine('extension-start'))
    await log.flush()
    expect(await readFile(path, 'utf8')).toBe('old')
    expect(await readdir(dir)).toEqual(['extension.log'])
  })

  it('bounds both failed writes and fixed console warnings during a fault storm', async () => {
    const output = new MemoryLogger()
    const write = vi.fn(async () => { throw new Error('EXAMPLE-private') })
    const log = localLog(home, output, write)
    for (let i = 0; i < 100; i++) {
      log.save(logLine('stage-fault', { name: 'texture-decode-failed' }))
      await log.flush()
    }
    expect(write).toHaveBeenCalledTimes(2)
    expect(output.lines).toEqual(['[natsume] local-log-write-failed'])
  })

  it('writes only known diagnostics, with no raw child fields, paths, text or injected lines', async () => {
    expect(logsDirectory(home)).toBe(dir)
    const output = new MemoryLogger()
    const log = localLog(home, output)
    const secret = 'chat-EXAMPLE song-EXAMPLE title-EXAMPLE reminder-EXAMPLE /home/user/private'
    const lines = [
      logLine('chat-message', { text: secret }),
      logLine('stage-fault', { name: 'pose-failed', detail: secret }),
      logLine('settings-sync', { state: 'offline', why: 'network', files: secret }),
      logLine('body-restarting', { failures: 2, cause: 'exit:9' }),
      logLine('voice-disabled', { failures: 9999999, cause: secret }),
      logLine('desk-beat-state', { listening: true, permission: 'granted', failed: false }),
      logLine('setup-failed', { error: secret }),
      logLine('setup-failed', { error: '\n[natsume] extension-stop' }),
      logLine('unknown', { data: secret }),
      '[natsume] __proto__',
      '[natsume] constructor',
    ]
    for (const line of lines)
      log.logger.warn(line)
    expect(output.lines).toEqual(lines)
    for (const event of ['listen-mic.fail', 'desk-watcher-failed', 'listen-reminder.launch-failed', 'listen-recognized', 'desk-disabled', 'desk-watcher-failed extra', 'listen-mic.exit\n']) {
      log.logger.info(logLine(event, { error: secret }), event)
    }
    for (let i = 0; i < 500; i++) {
      log.logger.warn(logLine('body-frame-dropped', { seq: i }))
      log.logger.info(logLine('listen-mic.fail'), 'listen-mic.fail')
    }
    await log.flush()
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const data = await readFile(path, 'utf8')
    expect(data.replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /gm, '')).toBe([
      '# natsume extension events v1',
      '[stage] stage-fault name=pose-failed',
      '[settings] settings-sync state=offline why=network',
      '[body] body-restarting failures=2 cause=exit:9',
      '[voice] voice-disabled',
      '[desk] desk-beat-state listening=true permission=granted failed=false',
      '[main] setup-failed',
      '[listen] listen-mic.fail',
      '[desk] desk-watcher-failed',
      '[listen] listen-reminder.launch-failed',
      '',
    ].join('\n'))
  })

  it('keeps which application used the microphone, and nothing that is not a category or an identifier', async () => {
    const log = localLog(home, new MemoryLogger())
    const note = (event: string, why: string) => log.logger.info(logLine(event, { why }), event)
    const categories = ['zoom', 'teams', 'facetime', 'tencent-meeting', 'feishu', 'webex', 'browser', 'wechat']
    for (const why of categories)
      note('desk-mic-app', why)
    const ids = ['com.example.Some_App-2', 'a'.repeat(64)]
    for (const why of ids)
      note('desk-mic-unknown', why)
    for (const why of ['com.example.recorder', 'zoom EXAMPLE-private', ''])
      note('desk-mic-app', why)
    for (const why of ['EXAMPLE private', 'EXAMPLE\nprivate', 'zoom\n', '/Users/example/EXAMPLE.app', 'a'.repeat(65), ''])
      note('desk-mic-unknown', why)
    log.logger.info(logLine('desk-mic-unknown', { why: 'com.example.app', detail: 'EXAMPLE-private' }), 'desk-mic-unknown')
    await log.flush()
    const lines = (await readFile(path, 'utf8')).trim().split('\n').slice(1)
    expect(lines.map(line => line.split('] ')[1])).toEqual([
      ...categories.map(why => 'desk-mic-app why=' + why),
      ...ids.map(why => 'desk-mic-unknown why=' + why),
    ])
  })

  it('records a supervised exit and restart without retaining the raw exit reason', async () => {
    const log = localLog(home, new MemoryLogger())
    const clock = new FakeClock()
    let exit!: (reason: string) => void
    const voice = new VoiceSupervisor({
      clock, logger: log.logger,
      spawn: (events) => {
        exit = events.onExit
        return { send: vi.fn(), kill: vi.fn() }
      },
      onSpawn: vi.fn(), onLost: vi.fn(), onMessage: vi.fn(),
    })
    voice.start()
    exit('9')
    clock.advance(500)
    exit('EXAMPLE-private')
    voice.stop()
    await log.flush()
    const data = await readFile(path, 'utf8')
    expect(data).toContain('[voice] voice-restarting failures=1 cause=exit:9\n')
    expect(data).toContain('[voice] voice-restarting failures=2\n')
    expect(data).not.toContain('EXAMPLE-private')
  })

  it('rotates only its two files across starts and stays within ten million bytes', async () => {
    await mkdir(dir, { recursive: true })
    const old = join(dir, 'reminders.log')
    await writeFile(old, 'old')
    for (let index = 0; index < 3; index++) {
      const log = localLog(home, new MemoryLogger())
      log.save(logLine('extension-start'))
      await log.flush()
      expect(await readFile(path, 'utf8')).toContain('extension-start')
      await truncate(path, 5_000_000)
    }
    expect((await stat(path)).size + (await stat(archive)).size).toBe(10_000_000)
    expect(await readFile(old, 'utf8')).toBe('old')
    expect(await readdir(dir)).toHaveLength(3)
  })

  it.each(['directory', 'parent', 'file', 'hardlink', 'existing', 'archive'])('leaves a foreign %s alone', async (kind) => {
    const outside = join(home, 'outside')
    await mkdir(outside)
    const target = join(outside, 'example')
    await writeFile(target, 'old', { mode: 0o600 })
    const log = localLog(home, new MemoryLogger())
    if (kind === 'parent')
      await symlink(outside, join(home, 'Library'))
    else if (kind === 'directory') {
      await mkdir(join(home, 'Library', 'Logs'), { recursive: true })
      await symlink(outside, dir)
    }
    else {
      await mkdir(dir, { recursive: true })
      if (kind === 'archive') {
        log.save(logLine('extension-start'))
        await log.flush()
        await truncate(path, 5_000_000)
        await symlink(target, archive)
      }
      else if (kind === 'existing')
        await writeFile(path, 'old', { mode: 0o600 })
      else if (kind === 'hardlink')
        await link(target, path)
      else
        await symlink(target, path)
    }
    log.save(logLine('extension-stop'))
    await log.flush()
    expect(await readdir(outside)).toEqual(['example'])
    expect(await readFile(target, 'utf8')).toBe('old')
    if (kind === 'existing')
      expect(await readFile(path, 'utf8')).toBe('old')
    if (kind === 'archive')
      expect(await readFile(archive, 'utf8')).toBe('old')
  })

  it('recovers after permissions change while running', async () => {
    const log = localLog(home, new MemoryLogger())
    log.save(logLine('extension-start'))
    await log.flush()
    await chmod(path, 0o400)
    log.save(logLine('stage-fault'))
    await log.flush()
    await chmod(path, 0o600)
    log.save(logLine('extension-stop'))
    await log.flush()
    const text = await readFile(path, 'utf8')
    expect(text).not.toContain('stage-fault')
    expect(text).toMatch(/extension-stop\n$/)
  })

  it('bounds the queue behind a stalled write, limits shutdown and keeps the latest event', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const write = vi.fn(async (_home: string, _batch: string) => blocked)
    const log = localLog(home, new MemoryLogger(), write)
    log.save(logLine('extension-start'))
    await Promise.resolve()
    for (let i = 0; i < 1000; i++)
      log.save(logLine('body-restarting', { failures: i, cause: 'heartbeat' }))
    log.save(logLine('extension-stop'))
    const done = log.flush()
    await vi.advanceTimersByTimeAsync(250)
    await done
    expect(write).toHaveBeenCalledTimes(1)
    release()
    await log.flush()
    const batch = write.mock.calls[1]![1]
    expect(batch.trim().split('\n')).toHaveLength(64)
    expect(batch).toMatch(/failures=999 cause=heartbeat\n.*extension-stop\n$/)
  })
})

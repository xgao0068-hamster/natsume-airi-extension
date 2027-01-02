/** `natsume-listen/mic_spec.lua`, with a recorder that only writes down what it gets. */
import type { OpenOptions, Segment, SegmentEnd } from './mic'

import { describe, expect, it, vi } from 'vitest'

import { createEarsRig } from './ears-test-support'
import { LINGER_SECONDS, REC_GRACE_SECONDS, SETTLE } from './mic'

function rig() {
  const out = createEarsRig()
  const mic = out.ears.mic
  const ends: SegmentEnd[] = []
  const open = (owner: Parameters<typeof mic.open>[0], options: OpenOptions = {}): Segment => {
    const result = mic.open(owner, { onEnd: (_, end) => void ends.push(end), ...options })
    if (!result.ok)
      throw new Error(result.error)
    return result.segment
  }
  const ended = (segment: Segment, why = '说完'): void =>
    out.recorder().say({ recEnd: segment.id, path: segment.path, why, cancelled: false })
  /** The name call is wanted, without the wake rules in between. */
  const wake = (): void => mic.setWake(true)
  return Object.assign(out, { mic, ends, open, ended, wake })
}

const guardSeconds = (max: number): number => max + REC_GRACE_SECONDS

describe('the keeper of the microphone', () => {
  it('starts no process when nobody needs it', () => {
    const r = rig()
    r.mic.sync()
    expect(r.recorders).toHaveLength(0)
  })

  it('opens a segment: the process starts with --wake off and gets rec with pre-roll and limit', () => {
    const r = rig()
    const started = vi.fn()
    const segment = r.open('keys', { pre: 0.3, max: 60, name: 'key', onStart: s => started(s.pre) })
    expect(r.recorder().option('--wake')).toBe('off')
    expect(r.recorder().sent).toContain(`rec ${segment.id} 0.3 60 ${segment.path}`)
    expect(segment.path).toContain('/home/user/rec/key-')
    expect(r.mic.status().who).toBe('按键')
    r.recorder().say({ rec: segment.id, path: segment.path, pre: 0.3 })
    expect(started).toHaveBeenCalledWith(0.3)
    r.mic.close(segment)
    expect(r.recorder().sent).toContain(`recend ${segment.id}`)
    r.ended(segment)
    expect(r.ends.map(end => end.why)).toEqual(['说完'])
    expect(r.mic.busy()).toBe(false)
  })

  it('keeps the process 60 s after a recording when the name call is off', () => {
    const r = rig()
    r.ended(r.open('keys'))
    const first = r.recorder()
    expect(first.running).toBe(true)
    expect(r.mic.status().linger).toBe(true)
    const second = r.open('dictation')
    expect(r.recorder()).toBe(first)
    expect(r.mic.status().linger).toBe(false)
    r.ended(second)
    r.time.advance(LINGER_SECONDS)
    expect(first.stopped).toBe(true)
    expect(r.time.pending).toBe(0)
  })

  it('keeps the process running for the name call and sets no timer', () => {
    const r = rig()
    r.wake()
    expect(r.recorder().sent).toContain('wake on')
    r.ended(r.open('keys'))
    expect(r.recorder().running).toBe(true)
    expect(r.time.pending).toBe(0)
  })

  it('stops the name call in a meeting, still records for the key, and closes at once', () => {
    const r = rig()
    r.wake()
    const first = r.recorder()
    r.mic.setHard(true)
    expect(first.stopped).toBe(true)
    const segment = r.open('keys')
    const second = r.recorder()
    expect(second).not.toBe(first)
    expect(second.sent).not.toContain('wake on')
    r.ended(segment)
    expect(second.stopped).toBe(true)
    expect(r.time.pending).toBe(0)
  })

  it('gives the microphone by priority', () => {
    const r = rig()
    const confirm = r.open('confirmation')
    const keys = r.open('keys')
    r.ended(confirm, `让给 ${keys.id}`)
    expect(r.ends[0]!.why).toBe(`让给 ${keys.id}`)
    expect(r.mic.status().who).toBe('按键')
    const chat = r.mic.open('chat')
    expect(chat).toEqual({ ok: false, error: '麦克风正给「按键」用' })
  })

  it('calls beforeOpen for the priority of the name call and above', () => {
    const r = rig()
    const before = vi.fn()
    r.mic.beforeOpen = before
    const asked = r.open('ask')
    expect(before).toHaveBeenLastCalledWith('ask')
    before.mockClear()
    r.ended(asked)
    r.open('confirmation')
    expect(before).not.toHaveBeenCalled()
  })

  it('restarts after the segment that is being written', () => {
    const r = rig()
    r.wake()
    const first = r.recorder()
    const segment = r.open('keys')
    r.mic.restart('唤醒设置改了')
    expect(first.running).toBe(true)
    r.ended(segment)
    expect(first.stopped).toBe(true)
    expect(r.recorder()).not.toBe(first)
    expect(r.recorder().running).toBe(true)
  })

  it('tells the open segment when the process exits, and starts again after 5 s', () => {
    const r = rig()
    r.wake()
    r.open('keys')
    r.recorder().exit()
    expect(r.ends[0]!.why).toBe('录音进程意外退出')
    expect(r.mic.running()).toBe(false)
    r.time.advance(4)
    expect(r.recorders).toHaveLength(1)
    r.time.advance(1)
    expect(r.recorders).toHaveLength(2)
    expect(r.mic.running()).toBe(true)
  })

  it('cancels with reccancel, and sends nothing for a segment that is over', () => {
    const r = rig()
    const segment = r.open('keys')
    r.mic.cancel(segment)
    expect(r.recorder().sent).toContain(`reccancel ${segment.id}`)
    r.ended(segment, '不要了')
    const sent = [...r.recorder().sent]
    r.mic.close(segment)
    r.mic.cancel(segment)
    expect(r.recorder().sent).toEqual(sent)
  })
})

describe('a recorder that does not answer (#194)', () => {
  it('drops the segment and its guard when the process exits, so a low priority gets the microphone', () => {
    const r = rig()
    const segment = r.open('keys', { max: 62 })
    const first = r.recorder()
    first.exit()
    expect(r.ends[0]!.why).toBe('录音进程意外退出')
    expect(segment.ended).toBe(true)
    expect(r.mic.busy()).toBe(false)
    r.open('chat', { max: 32 })
    expect(r.recorder()).not.toBe(first)
  })

  it('keeps no segment when the process cannot start', () => {
    const r = rig()
    r.state.spawnFails = true
    expect(r.mic.open('keys', { max: 62 })).toEqual({ ok: false, error: '麦克风进程起不来' })
    expect(r.mic.busy()).toBe(false)
    expect(r.mic.running()).toBe(false)
    r.state.spawnFails = false
    r.open('chat', { max: 32 })
    expect(r.recorder().running).toBe(true)
  })

  it('ends the segment when the start fails later, as Node tells it', () => {
    const r = rig()
    r.open('keys')
    r.recorder().exit(1, true)
    expect(r.ends[0]!.why).toBe('录音进程起不来')
    expect(r.mic.busy()).toBe(false)
  })

  it('stops a process that never ends a segment, after the limit and 30 s more', () => {
    const r = rig()
    const segment = r.open('keys', { max: 62 })
    const first = r.recorder()
    expect(r.mic.open('chat', { max: 32 }).ok).toBe(false)
    r.time.advance(guardSeconds(62) - 1)
    expect(first.stopped).toBe(false)
    r.time.advance(1)
    expect(first.stopped).toBe(true)
    expect(r.ends[0]!.why).toBe('录音进程超时没收好')
    expect(segment.ended).toBe(true)
    expect(r.mic.busy()).toBe(false)
    expect(r.time.pending).toBe(0)
    r.open('chat', { max: 32 })
    expect(r.recorder()).not.toBe(first)
  })

  it('counts 60 s without a limit, and starts again at once for the name call', () => {
    const r = rig()
    r.wake()
    const first = r.recorder()
    r.open('keys')
    r.time.advance(guardSeconds(60) - 1)
    expect(r.mic.busy()).toBe(true)
    r.time.advance(1)
    expect(r.mic.busy()).toBe(false)
    expect(first.stopped).toBe(true)
    expect(r.recorder()).not.toBe(first)
    expect(r.recorder().running).toBe(true)
  })

  it('ignores the old process and the old guard after a restart', () => {
    const r = rig()
    r.wake()
    const first = r.recorder()
    const one = r.open('keys', { max: 62 })
    r.mic.restart('唤醒设置改了')
    r.ended(one)
    expect(first.stopped).toBe(true)
    const second = r.recorder()
    r.time.advance(40)
    const two = r.open('confirmation', { max: 62 })
    first.exit(0)
    r.time.advance(guardSeconds(62) - 40 + 1)
    expect(two.ended).toBe(false)
    expect(r.mic.status().who).toBe('确认')
    expect(second.running).toBe(true)
    expect(r.ends).toHaveLength(1)
  })

  it('keeps a guard for a segment that is opened in onEnd', () => {
    const r = rig()
    const later: Segment[] = []
    const one = r.open('keys', {
      max: 62,
      onEnd: () => void later.push(r.open('keys', { max: 62 })),
    })
    r.ended(one)
    expect(later).toHaveLength(1)
    expect(r.mic.busy()).toBe(true)
    r.time.advance(guardSeconds(62))
    expect(later[0]!.ended).toBe(true)
    expect(r.mic.busy()).toBe(false)
  })

  it('leaves 30 s above the limit', () => {
    // Changed: one timer for each segment, not a look every 5 s.
    expect(REC_GRACE_SECONDS).toBe(30)
  })

  it('times out only a preempted segment and keeps the process', () => {
    const r = rig()
    const chat = r.open('chat', { max: 62 })
    const running = r.recorder()
    r.time.advance(10)
    const keys = r.open('keys', { max: 62 })
    r.time.advance(guardSeconds(62) - 10)
    expect(chat.ended).toBe(true)
    expect(r.ends.map(end => end.why)).toEqual(['录音进程超时没收好'])
    expect(keys.ended).toBe(false)
    expect(running.running).toBe(true)
    expect(r.mic.status().who).toBe('按键')
    r.ended(chat, `让给 ${keys.id}`)
    expect(r.ends).toHaveLength(1)
    r.time.advance(10)
    expect(keys.ended).toBe(true)
    expect(running.stopped).toBe(true)
  })

  it('tries a start again after 5, 15, 60, and 60 s while the name call is on', () => {
    const r = rig()
    r.wake()
    const first = r.recorder()
    r.open('keys', { max: 62 })
    r.state.spawnFails = true
    r.time.advance(guardSeconds(62))
    expect(first.stopped).toBe(true)
    expect(r.mic.running()).toBe(false)
    let spawns = r.state.spawns
    for (const seconds of [5, 15, 60, 60]) {
      r.time.advance(seconds - 1)
      expect(r.state.spawns).toBe(spawns)
      r.time.advance(1)
      expect(r.state.spawns).toBe(++spawns)
    }
    r.state.spawnFails = false
    r.time.advance(60)
    expect(r.mic.running()).toBe(true)
    expect(r.time.pending).toBe(0)
  })

  it('does not try by itself when the name call is off', () => {
    const r = rig()
    r.state.spawnFails = true
    expect(r.mic.open('keys').ok).toBe(false)
    expect(r.time.pending).toBe(0)
    r.state.spawnFails = false
    expect(r.mic.open('keys').ok).toBe(true)
  })

  it('starts the name call again after the meeting when a start failed', () => {
    const r = rig()
    r.wake()
    r.mic.setHard(true)
    r.state.spawnFails = true
    expect(r.mic.open('keys').ok).toBe(false)
    expect(r.time.pending).toBe(0)
    r.state.spawnFails = false
    r.mic.setHard(false)
    expect(r.mic.running()).toBe(true)
  })
})

describe('a recorder that keeps ending', () => {
  it('is still started again after ten exits in a row, and works as before once it comes up', () => {
    const r = rig()
    r.wake()
    const waits = [5, 15, 60, 60, 60, 60, 60, 60, 60, 60]
    for (const [exit, seconds] of waits.entries()) {
      r.recorder().exit()
      expect(r.mic.status().state).toBe('failed')
      r.time.advance(seconds - 1)
      expect(r.recorders).toHaveLength(exit + 1)
      r.time.advance(1)
      expect(r.recorders).toHaveLength(exit + 2)
    }
    r.up()
    expect(r.recorder().sent).toContain('wake on')
    expect(r.mic.status()).toMatchObject({ state: 'up', wake: 'up' })
    expect(r.ears.wake.statusText()).not.toContain('重试')
    r.ended(r.open('keys'))
    expect(r.ends.map(end => end.why)).toEqual(['说完'])
    expect(r.time.pending).toBe(0)
  })

  it('says that it is tried again while it waits', () => {
    const r = rig()
    r.ears.wake.arm()
    r.up()
    r.recorder().exit()
    expect(r.ears.wake.statusText()).toBe('录音小程序正在重试')
  })

  it('counts anew after a process that came up', () => {
    const r = rig()
    r.wake()
    for (let exit = 0; exit < 4; exit++) {
      r.recorder().say({ ready: 100 })
      r.recorder().exit()
      r.time.advance(5)
    }
    expect(r.recorders).toHaveLength(5)
  })

  it('tells of a missing permission, and tries again all the same', () => {
    const r = rig()
    const denied = vi.fn()
    r.mic.onDenied = denied
    r.wake()
    r.recorder().say({ error: 'permission' })
    r.recorder().exit()
    expect(denied).toHaveBeenCalledTimes(1)
    expect(r.mic.status().permissionDenied).toBe(true)
    r.time.advance(5)
    r.recorder().say({ ready: 100 })
    expect(r.mic.status().permissionDenied).toBe(false)
  })
})

describe('the microphone that comes and goes', () => {
  it.each(['device', 'format'])('goes on in the same process after a new %s, with the recording and her voice held', (why) => {
    const r = rig()
    r.wake()
    r.up()
    const first = r.recorder()
    const segment = r.open('keys')
    r.holds.length = 0
    first.say({ reopen: why })
    expect(first.running).toBe(true)
    expect(r.recorders).toHaveLength(1)
    expect(r.mic.status().state).toBe('starting')
    expect(r.holds).toEqual([SETTLE.start])
    expect(segment.ended).toBe(false)
    first.say({ ready: 300 })
    expect(r.mic.status()).toMatchObject({ state: 'up', wake: 'up' })
    expect(r.holds).toEqual([SETTLE.start, SETTLE.ready])
    r.mic.close(segment)
    r.ended(segment)
    expect(r.ends.map(end => end.why)).toEqual(['说完'])
  })

  it('waits without a microphone: the process stays, no timer runs, and nothing more is logged', () => {
    const r = rig()
    r.ears.wake.arm()
    r.up()
    const first = r.recorder()
    first.say({ waiting: true })
    const logged = r.logs.length
    r.time.advance(3600)
    expect(first.running).toBe(true)
    expect(r.recorders).toHaveLength(1)
    expect(r.time.pending).toBe(0)
    expect(r.logs).toHaveLength(logged)
    expect(r.logs.filter(entry => entry.event === 'mic.waiting')).toHaveLength(1)
    expect(r.ears.wake.statusText()).toBe('没有麦克风，接上就好')
    expect(r.mic.open('keys')).toEqual({ ok: false, error: '没有麦克风' })

    first.say({ reopen: 'device' })
    first.say({ ready: 300 })
    expect(r.ears.wake.statusText()).toBe('在听')
    expect(r.mic.open('keys').ok).toBe(true)
  })

  it('logs no name of a device', () => {
    const r = rig()
    r.wake()
    r.recorder().say({ device: 'Test Headphones' })
    r.recorder().say({ reopen: 'device' })
    // The names of devices can hold the name of a person.
    expect(JSON.stringify(r.logs)).not.toContain('Test Headphones')
  })
})

import type { ListenFiles, ListenInbound } from '../listen/messages'
import type { ListenEvent } from '../shared'
import type { ProcessHandle } from './process-child'

import { describe, expect, it, vi } from 'vitest'

import { localLog } from './local-log'
import { Listen, LISTEN_ARM_MS } from './listen'
import { FakeClock, MemoryLogger } from './test-support'

async function rig(options: { subscribed?: boolean, discoverFiles?: () => Promise<ListenFiles | undefined> } = {}) {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const children: { sent: ListenInbound[], killed: boolean, say: (message: unknown) => void, exit: () => void }[] = []
  const published: ListenEvent[] = []
  const state = { others: true, subscribed: options.subscribed ?? true, meeting: false, locked: false }
  const recording = vi.fn()
  const calendarChanged = vi.fn()
  const written: string[] = []
  const alone = { turn: vi.fn(), react: vi.fn(), command: vi.fn() }
  const listen = new Listen({
    clock,
    logger,
    spawn: (events): ProcessHandle<ListenInbound> => {
      const child = {
        sent: [] as ListenInbound[],
        killed: false,
        say: (message: unknown) => events.onMessage(message),
        exit: () => events.onExit('crashed'),
      }
      children.push(child)
      return {
        send: message => void child.sent.push(message),
        kill: () => {
          child.killed = true
        },
      }
    },
    discoverFiles: options.discoverFiles,
    files: {
      read: async () => {
        throw new Error('no file')
      },
      write: async text => void written.push(text),
    },
    others: () => state.others,
    subscribed: () => state.subscribed,
    locked: () => state.locked,
    calendarChanged,
    meeting: () => state.meeting,
    reduceMotion: () => false,
    publish: (event) => {
      if (state.subscribed)
        published.push(event)
      return state.subscribed
    },
    recording,
    quiet: vi.fn(),
    alone,
    pageChanged: () => {},
  })
  await listen.start()
  const child = () => children.at(-1)!
  const ready = (on = true) => child().say({ v: 1, type: 'listen.state', ready: on, page: {} })
  /** The process stays alive meanwhile. */
  const pass = (ms: number) => {
    for (let passed = 0; passed < ms; passed += 1000) {
      clock.advance(Math.min(1000, ms - passed))
      child().say({ v: 1, type: 'listen.heartbeat' })
    }
  }
  const active = () => child().sent.filter(message => message.type === 'listen.active').at(-1)?.on ?? false
  return { listen, clock, logger, children, child, published, state, recording, calendarChanged, written, alone, ready, pass, active }
}

describe('when the extension has `listen`', () => {
  it('says so only when the process can do all of it and her voice and the settings are taken', async () => {
    const r = await rig()
    r.child().say({ v: 1, type: 'listen.heartbeat' })
    expect(r.listen.taken()).toEqual([])
    r.ready(false)
    expect(r.listen.taken()).toEqual([])
    r.ready()
    expect(r.listen.taken()).toEqual(['listen'])
    r.state.others = false
    expect(r.listen.taken()).toEqual([])
  })

  it('takes the key and the microphone only after the sender heard it', async () => {
    const r = await rig()
    r.ready()
    r.pass(LISTEN_ARM_MS * 2)
    expect(r.active()).toBe(false)
    r.listen.told(r.listen.taken())
    expect(r.active()).toBe(true)
  })

  it('takes them by itself after a while when nobody asks', async () => {
    const r = await rig({ subscribed: false })
    r.ready()
    r.pass(LISTEN_ARM_MS - 1000)
    expect(r.active()).toBe(false)
    r.pass(2000)
    expect(r.active()).toBe(true)
  })

  it('tells the process each second how it stands, so that one that hears nothing lets go', async () => {
    const r = await rig()
    r.ready()
    r.listen.told(['listen'])
    const before = r.child().sent.length
    r.pass(3000)
    expect(r.child().sent.slice(before).filter(message => message.type === 'listen.active')).toHaveLength(3)
  })
})

describe('giving `listen` back', () => {
  it('lets go at once when a helper ended too often, and you are recorded no more', async () => {
    const r = await rig()
    r.ready()
    r.listen.told(['listen'])
    r.child().say({ v: 1, type: 'listen.busy', busy: true, mic: true, phase: 'listen' })
    r.ready(false)
    expect(r.listen.taken()).toEqual([])
    expect(r.active()).toBe(false)
    expect(r.recording).toHaveBeenLastCalledWith(false, false)
    expect(r.published.at(-1)).toEqual({ event: 'listen', busy: false, mic: false, phase: 'idle' })
  })

  it('does not take it again before the sender heard it again', async () => {
    const r = await rig()
    r.ready()
    r.listen.told(['listen'])
    r.ready(false)
    r.ready()
    expect(r.active()).toBe(false)
    r.listen.told(['listen'])
    expect(r.active()).toBe(true)
  })

  it('records real readiness after a quick restart, never a heartbeat alone', async () => {
    const r = await rig()
    const batches: string[] = []
    const log = localLog('', new MemoryLogger(), async (_, batch) => { batches.push(batch) })
    r.logger.info = log.logger.info
    r.logger.warn = log.logger.warn
    r.ready()
    r.listen.told(['listen'])
    r.child().exit()
    r.clock.advance(1000)
    r.child().say({ v: 1, type: 'listen.heartbeat' })
    await log.flush()
    expect(batches.join('').trim().split('\n').at(-1)).toContain('listen-restarting')
    r.ready()
    r.listen.told(['listen'])
    await log.flush()
    expect(batches.join('').match(/listen-state ready=true/g)).toHaveLength(2)
    expect(batches.join('').match(/listen-taken/g)).toHaveLength(2)
  })

  it('lets go when the process is gone, and waits for the new one', async () => {
    const r = await rig()
    r.ready()
    r.listen.told(['listen'])
    r.child().exit()
    expect(r.listen.taken()).toEqual([])
    r.clock.advance(1000)
    expect(r.children).toHaveLength(2)
    // Alive is not ready.
    r.child().say({ v: 1, type: 'listen.heartbeat' })
    expect(r.listen.taken()).toEqual([])
  })

  it('stays given back when the process fails three times', async () => {
    const r = await rig()
    for (let exit = 0; exit < 3; exit++) {
      r.ready()
      r.child().exit()
      r.clock.advance(1000)
    }
    expect(r.children).toHaveLength(3)
    expect(r.listen.taken()).toEqual([])
  })
})

describe('what the process says', () => {
  it('goes to the sender, and is done here when there is none', async () => {
    const r = await rig()
    r.child().say({ v: 1, type: 'listen.turn', name: 'listen_start', ear: true })
    r.child().say({ v: 1, type: 'listen.react', kind: 'success', text: '好了。' })
    r.child().say({ v: 1, type: 'listen.command', command: 'weather' })
    expect(r.published).toEqual([{ event: 'turn', name: 'listen_start', ear: true }, { event: 'react', kind: 'success', text: '好了。' }, { event: 'command', command: 'weather' }])
    expect(r.alone.turn).not.toHaveBeenCalled()
    r.state.subscribed = false
    r.child().say({ v: 1, type: 'listen.react', kind: 'success', text: '好了。' })
    expect(r.alone.react).toHaveBeenCalledWith('success', '好了。', undefined)
    r.child().say({ v: 1, type: 'listen.command', command: 'bigger' })
    r.child().say({ v: 1, type: 'listen.reload' })
    expect(r.alone.command.mock.calls).toEqual([['bigger'], ['reload']])
  })

  it('has the calendar looked at again here, also while there is a sender (PRO-1340)', async () => {
    const r = await rig()
    r.child().say({ v: 1, type: 'listen.calendar' })
    expect(r.calendarChanged).toHaveBeenCalledTimes(1)
    expect(r.published).toEqual([])
  })

  it('never replaces an explicit handoff with a late lookup (PRO-1410)', async () => {
    const discoverFiles = vi.fn(async () => ({ vocabulary: '/home/user/voice-vocabulary.json' }))
    const r = await rig({ discoverFiles })
    const pending = r.listen.settings({})
    expect(discoverFiles).toHaveBeenCalledOnce()
    const vocabulary = '/home/user/explicit.json'
    expect(r.listen.setFiles(vocabulary)).toBe(true)
    await pending
    await r.listen.settings({})
    expect(discoverFiles).toHaveBeenCalledOnce()
    expect(r.child().sent.filter(message => message.type === 'listen.configure').map(message => message.files)).toEqual([{ vocabulary }, { vocabulary }])
  })

  it('keeps the places of the vocabulary, and takes no other file', async () => {
    const r = await rig()
    r.listen.settings({ 'listen.wake': true })
    expect(r.listen.setFiles('relative.json')).toBe(false)
    expect(r.listen.setFiles('/home/user/words.txt')).toBe(false)
    expect(r.listen.setFiles('/home/user/words.json', '/home/user/own.json')).toBe(true)
    expect(r.written).toEqual(['{"vocabulary":"/home/user/words.json","private":"/home/user/own.json"}'])
    expect(r.child().sent.at(-1)).toMatchObject({ type: 'listen.configure', files: { vocabulary: '/home/user/words.json' } })
  })
})

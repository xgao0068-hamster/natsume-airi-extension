/** The recordings of the right ⌥ key, on the real keeper of the microphone. */
import type { Recording } from './talk-ports'

import { describe, expect, it, vi } from 'vitest'

import { createEarsRig } from './ears-test-support'
import { talkMicrophone } from './talk-mic'

function rig() {
  const r = createEarsRig()
  const microphone = talkMicrophone(r.ears.mic)
  const events = { started: vi.fn(), lost: vi.fn() }
  const open = (purpose: 'key' | 'dictation' = 'key'): Recording & { id: string } => {
    const opened = microphone.open(purpose, { pre: 0.3, max: 62 }, events)
    if ('error' in opened)
      throw new Error(opened.error)
    return opened as Recording & { id: string }
  }
  return Object.assign(r, { microphone, events, open })
}

describe('a recording of the key', () => {
  it('is a segment: it starts when the recorder writes, and close gives the loudest sample', () => {
    const r = rig()
    const recording = r.open()
    expect(r.recorder().sent).toContain(`rec ${recording.id} 0.3 62 ${recording.path}`)
    expect(recording.started).toBe(false)
    r.recorder().say({ rec: recording.id, path: recording.path, pre: 0.3 })
    expect(recording.started).toBe(true)
    expect(r.events.started).toHaveBeenCalledWith(recording)
    const done = vi.fn()
    r.microphone.close(recording, done)
    expect(r.recorder().sent).toContain(`recend ${recording.id}`)
    r.recorder().say({ recEnd: recording.id, why: '说完', cancelled: false, peak: 0.4 })
    expect(done).toHaveBeenCalledWith(0.4)
    expect(recording.ended).toBe(true)
    expect(r.events.lost).not.toHaveBeenCalled()
  })

  it('is lost when the recorder ends by itself', () => {
    const r = rig()
    const recording = r.open('dictation')
    expect(r.ears.mic.status().who).toBe('听写')
    r.recorder().exit()
    expect(r.events.lost).toHaveBeenCalledWith(recording, '录音进程意外退出')
  })

  it('tells nothing more after a cancel', () => {
    const r = rig()
    const recording = r.open()
    r.microphone.cancel(recording)
    expect(r.recorder().sent).toContain(`reccancel ${recording.id}`)
    r.recorder().say({ recEnd: recording.id, why: '不要了', cancelled: true })
    expect(r.events.lost).not.toHaveBeenCalled()
  })

  it('says why there is none', () => {
    const r = rig()
    r.state.spawnFails = true
    expect(r.microphone.open('key', { pre: 0.3, max: 62 }, r.events)).toEqual({ error: '麦克风进程起不来' })
  })
})

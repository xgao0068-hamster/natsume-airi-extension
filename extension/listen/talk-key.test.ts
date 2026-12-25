/** The right ⌥ key: the key cases of `listen_dictate_spec.lua`, and the races. */
import type { PermissionState } from './permissions'
import type { TalkConfig } from './talk-config'
import type { FinishOptions, Transcript } from './recognition'
import type { Microphone, Recording, RecordingEvents } from './talk-ports'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { DEFAULT_TALK_CONFIG } from './talk-config'
import { TalkKey, TIPS } from './talk-key'
import { Turn } from './turn'

interface FakeRecording extends Recording {
  started: boolean
  ended: boolean
  purpose: string
  options: { pre: number, max: number }
  events: RecordingEvents
  cancelled: boolean
  done?: (peak: number | undefined) => void
}

function setup(options: { config?: Partial<TalkConfig>, permission?: PermissionState, openError?: string } = {}) {
  const time = new FakeTime()
  const config: TalkConfig = { ...DEFAULT_TALK_CONFIG, ...options.config }
  const calls: string[] = []
  const logs: { event: string, fields: Record<string, unknown> }[] = []
  const recordings: FakeRecording[] = []
  const finished: { request: FinishOptions & { path: string }, done: (result: Transcript) => void }[] = []
  const words: Array<(final: string, pending: string) => void> = []
  const state = { permission: options.permission ?? 'granted' as PermissionState, segment: 0 }

  const microphone: Microphone = {
    open: (purpose, opened, events) => {
      if (options.openError !== undefined)
        return { error: options.openError }
      const recording: FakeRecording = { path: `/home/user/rec${recordings.length + 1}.wav`, started: false, ended: false, purpose, options: opened, events, cancelled: false }
      recordings.push(recording)
      return recording
    },
    close: (recording, done) => {
      (recording as FakeRecording).done = done
      calls.push('close')
    },
    cancel: (recording) => {
      (recording as FakeRecording).cancelled = true
      calls.push('cancel recording')
    },
  }
  const turn = new Turn({
    time,
    log: () => {},
    maxSeconds: () => 60,
    sink: {
      turn: (event, payload) => calls.push(`turn ${event}${(payload as { ear?: boolean } | undefined)?.ear ? ' ear' : ''}`),
      react: (kind, line) => calls.push(`react ${kind} ${line ?? ''}`),
    },
  })
  const key = new TalkKey({
    time,
    config: () => config,
    microphone,
    recognizer: {
      ensure: () => calls.push('ensure'),
      live: (_path, events) => {
        words.push(events.text)
        return {
          state: 'live',
          localWhisper: false,
          final: '',
          pending: '',
          segments: 0,
          finish: (path, done, options) => void finished.push({ request: { path, ...options }, done }),
          cancel: () => calls.push('cancel live'),
        }
      },
      recognize: (path, done, options) => void finished.push({ request: { path, ...options }, done }),
    },
    bank: { take: (path, record) => calls.push(`bank ${record.mode} ${path}`) },
    tip: {
      show: (kind, text) => calls.push(`${kind} ${text}`),
      live: (final, pending) => calls.push(`live ${final}|${pending}`),
      hide: () => calls.push('hide'),
    },
    turn,
    hearer: {
      begin: () => ++state.segment,
      handle: async (text, segment) => void calls.push(`handle ${text} ${segment}`),
    },
    dictation: {
      remember: async () => {
        calls.push('remember')
        return 7
      },
      insert: async (text, target) => void calls.push(`insert ${text} ${await target}`),
    },
    permission: () => state.permission,
    hush: () => calls.push('hush'),
    stopOthers: () => calls.push('stop others'),
    log: (event, fields) => logs.push({ event, fields }),
  })

  const rig = {
    key,
    time,
    calls,
    logs,
    recordings,
    finished,
    words,
    state,
    turn,
    last: () => recordings[recordings.length - 1]!,
    /** The microphone begins to write. */
    start(recording: FakeRecording = rig.last()) {
      recording.started = true
      recording.events.started(recording)
    },
    /** Down, the microphone starts, and it is held past 0.3 s. */
    hold() {
      key.down()
      rig.start()
      time.advance(0.31)
    },
    tap() {
      key.down()
      rig.start()
      time.advance(0.1)
      key.up()
    },
    /** Release, the tail, and the end of the recording. */
    release(peak = 0.5) {
      key.up()
      time.advance(0.3)
      rig.last().done!(peak)
    },
    answer(result: Partial<Transcript>) {
      finished[finished.length - 1]!.done({ engine: 'fake', ...result })
    },
    tips: () => calls.filter(call => /^(?:listen|think|note) /.test(call)),
  }
  return rig
}

describe('holding the right ⌥ key', () => {
  it('records at the press with 0.3 s before it, and listens after 0.3 s of holding', () => {
    const rig = setup()
    rig.key.down()
    expect(rig.last()).toMatchObject({ purpose: 'key', options: { pre: 0.3, max: 62 } })
    rig.start()
    expect(rig.calls).not.toContain('turn listen_start ear')
    rig.time.advance(0.31)
    expect(rig.calls).toContain('turn listen_start ear')
    expect(rig.tips()).toEqual([`listen ${TIPS.listen}`])
    expect(rig.calls).not.toContain('remember')
  })

  it('takes the pose at 0.3 s and says that the microphone is starting, until it writes', () => {
    const rig = setup()
    rig.key.down()
    rig.time.advance(0.31)
    expect(rig.calls).toContain('turn listen_start ear')
    expect(rig.tips()).toEqual([`listen ${TIPS.starting}`])
    expect(rig.words).toHaveLength(0)
    rig.start()
    expect(rig.tips()).toEqual([`listen ${TIPS.starting}`, `listen ${TIPS.listen}`])
    expect(rig.words).toHaveLength(1)
  })

  it('stops her at 0.3 s, also before the microphone writes, and not at a tap', () => {
    const rig = setup()
    rig.key.down()
    expect(rig.calls).not.toContain('hush')
    rig.key.up()
    expect(rig.calls).not.toContain('hush')
    rig.time.advance(5)
    rig.key.down()
    rig.time.advance(0.31)
    expect(rig.calls).toContain('hush')
    expect(rig.key.holding()).toBe(true)
  })

  it('records 0.25 s more after the release, then recognizes, and the command goes on', () => {
    const rig = setup()
    rig.hold()
    rig.key.up()
    expect(rig.calls).not.toContain('close')
    rig.time.advance(0.3)
    expect(rig.calls).toContain('close')
    rig.last().done!(0.5)
    expect(rig.calls).toContain('turn listen_end')
    expect(rig.calls).toContain(`think ${TIPS.think}`)
    rig.answer({ text: '打开备忘录' })
    expect(rig.calls).toContain('bank 按键 /home/user/rec1.wav')
    expect(rig.calls).toContain('handle 打开备忘录 1')
  })

  it('keeps the live words on the tip instead of 在想', () => {
    const rig = setup()
    rig.hold()
    rig.words[0]!('打开', '备忘')
    rig.release()
    expect(rig.calls).toContain('live 打开|备忘')
    expect(rig.calls).not.toContain(`think ${TIPS.think}`)
  })
})

describe('tap, then hold', () => {
  it('takes a hold within 0.4 s of a tap as dictation, and remembers the field at the press', async () => {
    const rig = setup()
    rig.tap()
    rig.time.advance(0.3)
    rig.hold()
    expect(rig.calls).toContain('remember')
    expect(rig.last().purpose).toBe('dictation')
    expect(rig.tips()).toContain(`listen ${TIPS.dictate}`)
    rig.release()
    expect(rig.finished[0]!.request.dictation).toBe(true)
    rig.answer({ text: '明天下午三点开会。' })
    await Promise.resolve()
    expect(rig.calls).toContain('bank 听写 /home/user/rec2.wav')
    expect(rig.calls).toContain('insert 明天下午三点开会。 7')
    expect(rig.calls.filter(call => call.startsWith('handle'))).toEqual([])
  })

  it('does not take a late hold, or one after typing, as dictation', () => {
    const rig = setup()
    rig.tap()
    rig.time.advance(1)
    rig.key.down()
    expect(rig.last().purpose).toBe('key')
    rig.key.up()
    rig.time.advance(5)
    rig.tap()
    rig.key.other()
    rig.time.advance(0.2)
    rig.key.down()
    expect(rig.last().purpose).toBe('key')
  })

  it('does not count a release while the microphone starts, after 0.3 s, as a tap', () => {
    const rig = setup()
    rig.key.down()
    rig.time.advance(0.5)
    rig.key.up()
    rig.time.advance(0.1)
    rig.key.down()
    expect(rig.last().purpose).toBe('key')
  })

  it('does nothing of this when dictation is switched off', () => {
    const rig = setup({ config: { dictate: false } })
    rig.tap()
    rig.key.down()
    expect(rig.last().purpose).toBe('key')
  })

  it('takes one result of a transcription, however often it comes', async () => {
    const rig = setup()
    rig.tap()
    rig.hold()
    rig.release()
    rig.answer({ text: '只插一次' })
    rig.answer({ text: '只插一次' })
    await Promise.resolve()
    expect(rig.calls.filter(call => call.startsWith('insert'))).toHaveLength(1)
  })
})

describe('the races of the key', () => {
  it('throws the recording away when the key goes up before the microphone writes', () => {
    const rig = setup()
    rig.key.down()
    rig.time.advance(0.31)
    rig.key.up()
    expect(rig.last().cancelled).toBe(true)
    expect(rig.calls).toContain('turn cancel')
    expect(rig.calls.at(-1)).toBe('hide')
    rig.start()
    rig.time.advance(1)
    expect(rig.calls).not.toContain('close')
    expect(rig.words).toHaveLength(0)
    expect(rig.turn.current().phase).toBe('idle')
  })

  it('ends a hold of 60 s as a release does', () => {
    const rig = setup()
    rig.hold()
    rig.time.advance(60)
    rig.time.advance(0.3)
    expect(rig.calls).toContain('close')
    expect(rig.key.holding()).toBe(false)
    rig.key.up()
    expect(rig.calls.filter(call => call === 'close')).toHaveLength(1)
  })

  it('gives up after 60 s when the microphone never wrote', () => {
    const rig = setup()
    rig.key.down()
    rig.time.advance(61)
    expect(rig.last().cancelled).toBe(true)
    expect(rig.tips()).toContain(`note ${TIPS.notReady}`)
    expect(rig.turn.current().phase).toBe('idle')
  })

  it('throws the recording away at another key or modifier, and then it was no tap', () => {
    const rig = setup()
    rig.hold()
    rig.key.other()
    expect(rig.last().cancelled).toBe(true)
    expect(rig.calls).toContain('cancel live')
    expect(rig.calls).toContain('turn cancel')
    rig.key.up()
    rig.time.advance(1)
    expect(rig.calls).not.toContain('close')
    rig.key.down()
    expect(rig.last().purpose).toBe('key')
  })

  it('says that a recording stopped while you held the key', () => {
    const rig = setup()
    rig.hold()
    rig.last().events.lost(rig.last(), 'exit')
    expect(rig.tips()).toContain(`note ${TIPS.lost}`)
    expect(rig.key.holding()).toBe(false)
    expect(rig.turn.current().phase).toBe('idle')
  })

  it('does not stay listening when the recording ends during the tail', () => {
    const rig = setup()
    rig.hold()
    rig.key.up()
    rig.last().ended = true
    rig.time.advance(0.3)
    expect(rig.calls).not.toContain('close')
    expect(rig.turn.current().phase).toBe('idle')
  })

  it('does nothing with a result that comes after a newer press', () => {
    const rig = setup()
    rig.hold()
    rig.release()
    rig.key.down()
    rig.answer({ text: '打开备忘录' })
    expect(rig.calls.filter(call => call.startsWith('handle'))).toEqual([])
    expect(rig.calls).toContain('bank 按键 /home/user/rec1.wav')
  })

  it('leaves the tip of the newer press when an older recording closes late', () => {
    const rig = setup()
    rig.hold()
    rig.key.up()
    rig.time.advance(0.3)
    const first = rig.last()
    rig.hold()
    rig.calls.length = 0
    first.done!(0.5)
    expect(rig.calls).toEqual([])
    expect(rig.finished).toHaveLength(1)
  })

  it('does not wait for a transcription: you can hold again at once, and the late result is dropped', () => {
    const rig = setup()
    rig.hold()
    rig.release()
    rig.time.advance(1)
    rig.hold()
    expect(rig.recordings).toHaveLength(2)
    expect(rig.tips().at(-1)).toBe(`listen ${TIPS.listen}`)
    rig.finished[0]!.done({ engine: 'fake', text: '迟到的话' })
    expect(rig.calls.filter(call => call.startsWith('handle'))).toEqual([])
  })

  it('ends the name call and a waiting preview at a new press', () => {
    const rig = setup()
    rig.key.down()
    expect(rig.calls).toContain('stop others')
    expect(rig.state.segment).toBe(1)
  })
})

describe('when there is nothing to recognize', () => {
  const run = (result: Partial<Transcript>, permission: PermissionState = 'granted') => {
    const rig = setup()
    rig.hold()
    rig.release()
    rig.state.permission = permission
    rig.answer(result)
    return rig
  }

  it('says that nothing was heard, also for a quiet recording', () => {
    const rig = run({ error: 'no_speech', peak: 0.0005 })
    expect(rig.calls).toContain('note 没听到，再说一次')
    expect(rig.calls).toContain('react unclear 太短了，没听到。')
  })

  it('names the permission only when it is refused or the recording is all zeros', () => {
    for (const rig of [run({ error: 'no_speech', peak: 0 }), run({ error: 'no_speech', peak: 0.2 }, 'denied')]) {
      expect(rig.calls).toContain(`note ${TIPS.silent}`)
      expect(rig.calls).toContain('react failure 麦克风没有声音，检查一下权限。')
    }
    expect(TIPS.silent).toContain('AIRI')
  })

  it('keeps the words of the other failures', () => {
    expect(run({ error: 'local_unavailable' }).calls).toContain('react failure 这次没能用本机识别。')
    expect(run({ error: 'asr_error' }).calls).toContain('react failure 没听成，再试一次。')
    expect(run({ error: 'other' }).calls).toContain('react unclear ……再说一遍。')
  })

  it('opens no microphone while the permission is refused or not decided', () => {
    for (const [permission, tip] of [['denied', TIPS.silent], ['undetermined', TIPS.undecided]] as const) {
      const rig = setup({ permission })
      rig.key.down()
      rig.time.advance(0.31)
      expect(rig.recordings).toHaveLength(0)
      expect(rig.tips()).toEqual([`note ${tip}`])
      expect(rig.calls).not.toContain('turn listen_start ear')
      rig.key.up()
      // The hint stays for its time after the release.
      expect(rig.calls).not.toContain('hide')
    }
  })

  it('shows why there is no recording', () => {
    const rig = setup({ openError: '麦克风用不了' })
    rig.key.down()
    rig.time.advance(0.31)
    rig.key.up()
    expect(rig.tips()).toEqual(['note 麦克风用不了'])
    expect(rig.calls).not.toContain('hide')
  })

  it('never writes the words to the log', () => {
    const rig = run({ text: '一句私下的话' })
    expect(JSON.stringify(rig.logs)).not.toContain('私下')
    expect(rig.logs).toContainEqual({ event: 'recognized', fields: { engine: 'fake', ms: undefined, chars: 6, dictation: false } })
  })
})

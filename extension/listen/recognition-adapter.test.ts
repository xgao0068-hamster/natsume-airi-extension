import type { LiveHandle, LiveStartOptions } from './asr/recognizer'
import type { Transcript } from './recognition'
import type { EnginePorts } from './recognition-adapter'

import { describe, expect, it } from 'vitest'

import { recognition } from './recognition-adapter'

function setup() {
  const calls: string[] = []
  const handle: LiveHandle = { file: '/home/user/rec1.wav', state: 'starting', label: 'soniox 实时', final: '', sentences: 0 }
  let said: (final: string, pending: string) => void = () => {}
  let options: LiveStartOptions = {}
  const engines: EnginePorts = {
    warm: async () => void calls.push('warm'),
    liveStart: (_file, onText, given = {}) => {
      said = onText!
      options = given
      return handle
    },
    liveFinish: (_handle, _file, done, request) => {
      calls.push(`finish ${request?.kind} ${request?.peak}`)
      done({ text: '好' }, '本机 whisper')
    },
    liveCancel: () => void calls.push('cancel'),
    recognize: (_file, done, request) => {
      calls.push(`recognize ${request?.kind} ${request?.peak}`)
      done({ error: 'no_speech' }, '录音')
    },
  }
  return { calls, handle, engines, port: recognition(engines), say: (final: string, pending: string) => said(final, pending), options: () => options }
}

describe('the recognizer as the key and the name call ask for it', () => {
  it('follows a recording, and gives the engine with the words', () => {
    const rig = setup()
    const heard: string[] = []
    const live = rig.port.live('/home/user/rec1.wav', { text: (final, pending) => heard.push(`${final}|${pending}`) }, { call: true })
    expect(rig.options().call).toBe(true)
    expect(live.state).toBe('starting')
    rig.say('打开', '备')
    expect(live.pending).toBe('备')
    expect(heard).toEqual(['打开|备'])
    rig.handle.label = '本机 whisper'
    rig.handle.state = 'failed'
    expect(live.localWhisper).toBe(true)
    expect(live.state).toBe('off')
    const results: Transcript[] = []
    live.finish('/home/user/rec1.wav', result => results.push(result), { dictation: true, peak: 0.5 })
    expect(results).toEqual([{ text: '好', engine: '本机 whisper' }])
    live.cancel()
    expect(rig.calls).toEqual(['finish dictate 0.5', 'cancel'])
  })

  it('loads at the press, and recognizes a whole recording', () => {
    const rig = setup()
    rig.port.ensure()
    const results: Transcript[] = []
    rig.port.recognize('/home/user/rec1.wav', result => results.push(result))
    expect(results).toEqual([{ error: 'no_speech', engine: '录音' }])
    expect(rig.calls).toEqual(['warm', 'recognize cmd undefined'])
  })
})

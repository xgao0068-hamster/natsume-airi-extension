/** The cases of `asr_privacy_spec.lua`, `asr_retry_spec.lua`, `local_live_spec.py`, and a part of `voice_env_spec.lua`. */
import { describe, expect, it } from 'vitest'

import { SocketRefused } from './soniox'
import { createRig, PEAK, RECORDING, settle, speech } from './test-support'
import { encodeWav } from './wav'

const HINT_DICTATE = '以下是一句普通话，用简体中文，带标点。'
const HINT_COMMAND = '开头常叫她的名字「夏目」。'

function answer(rig: ReturnType<typeof createRig>, at: number, text: string): void {
  rig.sockets[at]!.events.message(JSON.stringify({ tokens: [{ text, is_final: true }], finished: true }))
}

describe('what stays on this machine', () => {
  it('reads no Soniox key with local only, live off, and no Whisper model', async () => {
    const rig = createRig()
    rig.whisper.why = '缺模型'
    const live = rig.recognizer.liveStart(RECORDING)
    expect(live.state).toBe('off')
    rig.recognizer.liveFinish(live, RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.keys.reads).toBe(0)
    expect(rig.sockets).toHaveLength(0)
    expect(rig.results).toEqual([{ heard: { text: '合成识别' }, engine: 'sensevoice' }])
  })

  it('falls back to this machine only after a Whisper error', async () => {
    const rig = createRig()
    rig.whisper.answers.push({ error: 'asr_error', detail: 'exit' })
    rig.recognizer.recognize(RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.keys.reads).toBe(0)
    expect(rig.results.map(one => one.engine)).toEqual(['sensevoice'])
  })

  it('keeps a recording local when you switch to local only and back while the key is read', async () => {
    const rig = createRig({ asr: 'soniox' })
    rig.recognizer.recognize(RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.keys.reads).toBe(1)
    rig.switchTo('whisper')
    rig.switchTo('soniox')
    await rig.giveKey('fixture')
    expect(rig.sockets).toHaveLength(0)
    expect(rig.results.map(one => one.engine)).toEqual(['whisper'])
  })

  it('sends nothing at the release when you switched to local only within a segment without live words', async () => {
    const rig = createRig({ asr: 'soniox' })
    const live = rig.recognizer.liveStart(RECORDING)
    rig.switchTo('whisper')
    rig.switchTo('soniox')
    rig.recognizer.liveFinish(live, RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.keys.reads).toBe(0)
    expect(rig.sockets).toHaveLength(0)
    expect(rig.results).toHaveLength(1)
  })

  it('opens Soniox only when it is chosen, and stops an open stream at the switch to local', async () => {
    const rig = createRig({ asr: 'soniox', live: true })
    const live = rig.recognizer.liveStart(RECORDING)
    await rig.giveKey('fixture')
    expect(rig.sockets).toHaveLength(1)
    expect(rig.sockets[0]!.closed).toBe(false)
    rig.switchTo('whisper')
    expect(rig.sockets[0]!.closed).toBe(true)
    expect(live.state).toBe('failed')
    rig.switchTo('soniox')
    rig.recognizer.liveFinish(live, RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.sockets).toHaveLength(1)
    expect(rig.results).toEqual([{ heard: { text: '合成识别' }, engine: 'whisper' }])
  })

  it('#299 reads a new Soniox key for the next segment, and ignores a change of another key', async () => {
    const rig = createRig({ asr: 'soniox' })
    const segment = async (): Promise<void> => {
      rig.recognizer.recognize(RECORDING, rig.done, { peak: PEAK })
      await settle()
    }
    await segment()
    await rig.giveKey('old-key')
    expect(rig.sockets[0]!.headers).toEqual({ Authorization: 'Bearer old-key' })
    answer(rig, 0, '一')
    await segment()
    expect(rig.keys.reads).toBe(1)
    expect(rig.recognizer.forgetKey('deepseek-api')).toBe(false)
    await segment()
    expect(rig.keys.reads).toBe(1)
    expect(rig.recognizer.forgetKey('soniox-api')).toBe(true)
    await segment()
    expect(rig.keys.reads).toBe(2)
    await rig.giveKey('new-key')
    expect(rig.sockets.at(-1)!.headers).toEqual({ Authorization: 'Bearer new-key' })
  })

  it.each(['whisper', 'soniox'] as const)('stops a silent recording by the peak of the recorder (%s)', async (asr) => {
    const rig = createRig({ asr })
    rig.recognizer.liveFinish(undefined, RECORDING, rig.done, { peak: 32 / 32768 })
    await settle()
    expect(rig.results).toEqual([{ heard: { error: 'no_speech', peak: 32 / 32768 }, engine: '录音' }])
    expect(rig.keys.reads).toBe(0)
    expect(rig.sockets).toHaveLength(0)
    expect(rig.whisper.calls).toHaveLength(0)
    expect(rig.senseVoice.calls).toHaveLength(0)
  })

  it('falls back to this machine with the same recording when the whole recognition online fails', async () => {
    const rig = createRig({ asr: 'soniox' })
    rig.recognizer.liveFinish(undefined, RECORDING, rig.done, { peak: 33 / 32768 })
    await rig.giveKey('fixture')
    rig.sockets[0]!.events.closed(new Error('unreachable'))
    await settle()
    expect(rig.whisper.calls.map(call => call.path)).toEqual([RECORDING])
    expect(rig.results.map(one => one.engine)).toEqual(['whisper'])
  })

  it('does not upload after a switch to local while the peak of an old recording is read', async () => {
    let givePeak: (peak: number) => void = () => {}
    const rig = createRig({ asr: 'soniox', readPeak: () => new Promise((resolve) => { givePeak = resolve }) })
    rig.recognizer.recognize(RECORDING, rig.done)
    await settle()
    expect(rig.keys.reads).toBe(0)
    rig.switchTo('whisper')
    rig.switchTo('soniox')
    givePeak(PEAK)
    await settle()
    expect(rig.keys.reads).toBe(0)
    expect(rig.results).toHaveLength(1)
  })

  it('forgets a key that Soniox refuses, and keeps the words and the terms out of the log', async () => {
    const rig = createRig({ asr: 'soniox' })
    rig.recognizer.recognize(RECORDING, rig.done, { peak: PEAK })
    await rig.giveKey('bad-key')
    rig.sockets[0]!.events.message(JSON.stringify({ error_code: 401, error_message: '夏目' }))
    await settle()
    expect(rig.recognizer.keyState()).toBe('unknown')
    expect(JSON.stringify(rig.logs)).not.toContain('夏目')
    expect(rig.results.map(one => one.engine)).toEqual(['whisper'])
  })
})

describe('a handshake that Soniox refuses', () => {
  it.each(['whole', 'live'] as const)('forgets the key (%s)', async (way) => {
    const rig = createRig({ asr: 'soniox', live: true })
    rig.fault.refuse = new SocketRefused(401)
    if (way === 'whole') {
      rig.recognizer.recognize(RECORDING, rig.done, { peak: PEAK })
    }
    else {
      rig.recognizer.liveStart(RECORDING)
    }
    await rig.giveKey('bad-key')
    expect(rig.recognizer.keyState()).toBe('unknown')
  })
})

describe('the retry without the hint', () => {
  it('is on for a command of the key, without names of applications', async () => {
    const rig = createRig()
    rig.recognizer.recognize(RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.whisper.calls[0]!.options).toEqual({ hint: HINT_COMMAND, retry: true })
  })

  it('is off for dictation', async () => {
    const rig = createRig()
    rig.recognizer.recognize(RECORDING, rig.done, { kind: 'dictate', peak: PEAK })
    await settle()
    expect(rig.whisper.calls[0]!.options).toEqual({ hint: HINT_DICTATE, retry: false })
  })

  it('keeps the kind of a segment while its key is read', async () => {
    const rig = createRig({ asr: 'soniox' })
    const live = rig.recognizer.liveStart(RECORDING)
    rig.recognizer.liveFinish(live, RECORDING, rig.done, { kind: 'dictate', peak: PEAK })
    await rig.giveKey(undefined)
    expect(rig.whisper.calls[0]!.options).toEqual({ hint: HINT_DICTATE, retry: false })
  })

  it('is on for a command of the key through liveStart and liveFinish', async () => {
    const rig = createRig()
    const live = rig.recognizer.liveStart(RECORDING)
    rig.recognizer.liveFinish(live, RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.whisper.calls[0]!.options).toEqual({ hint: HINT_COMMAND, retry: true })
  })

  it('is on for the command after the name, which is recognized sentence by sentence', async () => {
    const rig = createRig()
    rig.content.set(RECORDING, encodeWav(speech()))
    rig.whisper.answers.push({ text: '打开计算器。' })
    const ends: string[] = []
    const live = rig.recognizer.liveStart(RECORDING, undefined, { call: true, onEndpoint: final => void ends.push(final) })
    await settle()
    expect(live).toMatchObject({ state: 'live', label: '本机 whisper' })
    await rig.run(0.1)
    expect(rig.whisper.calls).toEqual([{ path: `${RECORDING}.seg.wav`, options: { hint: HINT_COMMAND, retry: true } }])
    expect(ends).toEqual(['打开计算器。'])
    expect(rig.content.has(`${RECORDING}.seg.wav`)).toBe(false)
  })

  it('stays on for the name call while a dictation is still recognized', async () => {
    const rig = createRig()
    rig.recognizer.recognize(RECORDING, rig.done, { kind: 'dictate', peak: PEAK })
    rig.content.set(RECORDING, encodeWav(speech()))
    rig.recognizer.liveStart(RECORDING, undefined, { call: true })
    await rig.run(0.1)
    expect(rig.whisper.calls.map(call => call.options?.retry).sort()).toEqual([false, true])
  })
})

describe('local recognition without a model', () => {
  it('starts nothing and says why when neither engine can work', async () => {
    const rig = createRig()
    rig.whisper.why = '缺 ggml-large-v3-turbo-q5_0.bin'
    rig.senseVoice.why = '缺 tokens.txt'
    rig.recognizer.recognize(RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.results).toEqual([{ heard: { error: 'local_unavailable', detail: '缺 tokens.txt' }, engine: 'sensevoice' }])
    expect(rig.whisper.calls).toHaveLength(0)
    expect(rig.senseVoice.calls).toHaveLength(0)
  })

  it('shows no live words without SenseVoice, and recognizes the whole recording', async () => {
    const rig = createRig({ live: true })
    rig.senseVoice.why = '缺 model.int8.onnx'
    const live = rig.recognizer.liveStart(RECORDING)
    await settle()
    expect(live.state).toBe('off')
    rig.recognizer.liveFinish(live, RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.results.map(one => one.engine)).toEqual(['whisper'])
  })

  it('does not look for SenseVoice for the name call while Whisper is there', async () => {
    const rig = createRig()
    rig.senseVoice.why = '缺 model.int8.onnx'
    const live = rig.recognizer.liveStart(RECORDING, undefined, { call: true })
    await settle()
    expect(live.state).toBe('live')
  })
})

describe('the preview while you hold the key', () => {
  it('is dropped at the release, and the whole recording is recognized', async () => {
    const rig = createRig({ live: true })
    rig.content.set(RECORDING, encodeWav(speech()))
    const live = rig.recognizer.liveStart(RECORDING)
    await rig.run(0.1)
    expect(live).toMatchObject({ state: 'live', label: '本机 preview' })
    rig.recognizer.liveFinish(live, RECORDING, rig.done, { peak: PEAK })
    await settle()
    expect(rig.results).toEqual([{ heard: { text: '合成识别' }, engine: 'whisper' }])
  })
})

describe('the first load of Whisper', () => {
  it('loads it once after the install, and not without a model', async () => {
    const rig = createRig()
    expect(await rig.recognizer.prime()).toBe(true)
    expect(rig.whisper.loaded).toBe(true)
    rig.whisper.unload()
    rig.whisper.why = '缺模型'
    expect(await rig.recognizer.prime()).toBe(false)
    expect(rig.whisper.loaded).toBe(false)
  })
})

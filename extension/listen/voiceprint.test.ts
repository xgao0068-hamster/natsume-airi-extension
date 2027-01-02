/** `natsume-listen/listen_vp_spec.lua`: the five sentences, what is kept, and the download of the model. */
import { describe, expect, it, vi } from 'vitest'

import { createEarsRig, PATHS, settle } from './ears-test-support'
import { meanVoice, parseProfile, SPEAKER_MODEL, VOICEPRINT_LINES } from './voiceprint'

const OLD = {
  version: 2,
  devices: {
    '测试麦克风': { date: '旧', n: 5, emb: [1, 0] },
    '耳机': { date: '耳机的', n: 5, emb: [0, 1] },
  },
}
const PART = `${PATHS.model}.part`

function rig(profile: unknown = OLD) {
  const r = createEarsRig()
  r.state.device = '测试麦克风'
  r.voiceFiles.sizes.set(PATHS.model, 1)
  r.voiceFiles.content.set(PATHS.profile, JSON.stringify(profile))
  const voice = r.ears.voiceprint
  const restart = vi.spyOn(r.ears.wake, 'restart')
  const hold = vi.spyOn(r.ears.wake, 'hold')
  const stored = () => parseProfile(r.voiceFiles.content.get(PATHS.profile))!
  const step = async (seconds: number): Promise<void> => {
    r.time.advance(seconds)
    await settle()
  }
  const segments = (): string[] => r.recorders.flatMap(recorder => recorder.sent).filter(line => line.startsWith('rec '))
  /** The recorder ends the sentence that it writes now. */
  const recorded = async (why = '太长'): Promise<void> => {
    const id = segments().at(-1)!.split(' ')[1]!
    r.recorder().say({ recEnd: id, why, cancelled: why === '不要了' })
    await settle()
  }
  /** All five sentences, after `enroll`. */
  const recordAll = async (): Promise<void> => {
    await step(0.5)
    for (const _ of VOICEPRINT_LINES) {
      await step(2)
      await recorded()
      await step(0.6)
    }
  }
  const last = async () => (await voice.status()).last
  return Object.assign(r, { voice, restart, hold, stored, step, segments, recorded, recordAll, last })
}

describe('recording the voiceprint', () => {
  it('does not start without the model, and says so', async () => {
    const r = rig()
    r.voiceFiles.sizes.delete(PATHS.model)
    expect(await r.voice.enroll()).toEqual({ ok: false, why: '还没有声纹模型' })
    expect((await r.voice.status()).model).toBe(false)
  })

  it('holds the name call, records five sentences, and puts the new one in place of the old', async () => {
    const r = rig()
    const onUpdate = vi.fn()
    let embedded: readonly string[] = []
    r.state.embed = async (_, files) => {
      embedded = files
      return files.map(() => [1, 0])
    }
    expect(await r.voice.enroll(onUpdate)).toEqual({ ok: true })
    expect(r.hold).toHaveBeenLastCalledWith('voiceprint', true)
    await r.step(0.5)
    expect(await r.voice.status()).toMatchObject({ i: 1, line: VOICEPRINT_LINES[0], total: 5, device: '测试麦克风' })
    for (const _ of VOICEPRINT_LINES) {
      await r.step(2)
      await r.recorded()
      await r.step(0.6)
    }
    expect(embedded).toEqual([1, 2, 3, 4, 5].map(n => `${PATHS.recordings}/${n}.wav`))
    expect(r.segments()[0]).toBe(`rec h1 0 4.5 ${PATHS.recordings}/1.wav`)
    // The recorder does not write over a file.
    expect(r.voiceFiles.removed).toEqual(expect.arrayContaining([...embedded]))
    expect(r.stored().devices['测试麦克风']).toEqual({ n: 5, date: '2026-01-02 03:04', emb: [1, 0] })
    expect(r.stored().devices['耳机']).toEqual(OLD.devices['耳机'])
    expect(r.stored().model).toBe('model.onnx')
    expect(r.voiceFiles.content.has(`${PATHS.profile}.new`)).toBe(false)
    expect((await r.last())?.ok).toBe(true)
    expect(r.restart).toHaveBeenCalledTimes(1)
    expect(r.hold).toHaveBeenLastCalledWith('voiceprint', false)
    expect(onUpdate.mock.calls.length).toBeGreaterThan(5)
    expect(JSON.stringify(r.logs.filter(line => line.event.startsWith('voiceprint')))).not.toContain('测试麦克风')
  })

  it('keeps the old one when a sentence is not like the others', async () => {
    const r = rig()
    r.state.embed = async () => [[1, 0], [1, 0], [1, 0], [1, 0], [0, 1]]
    await r.voice.enroll()
    await r.recordAll()
    expect(r.stored().devices['测试麦克风']!.date).toBe('旧')
    expect(await r.last()).toMatchObject({ ok: false, msg: expect.stringContaining('再录一次') })
    expect(r.voiceFiles.content.has(`${PATHS.profile}.new`)).toBe(false)
  })

  it('needs four sentences with a voice', async () => {
    const few = rig()
    few.state.embed = async () => [null, null, [1, 0], [1, 0], [1, 0]]
    await few.voice.enroll()
    await few.recordAll()
    expect(few.stored().devices['测试麦克风']!.date).toBe('旧')

    const enough = rig()
    enough.state.embed = async () => [null, [1, 0], [1, 0], [1, 0], [1, 0]]
    await enough.voice.enroll()
    await enough.recordAll()
    expect(enough.stored().devices['测试麦克风']!.n).toBe(4)
  })

  it('stops in the middle: the old one stays, the segment is cancelled, and nothing more is recorded', async () => {
    const r = rig()
    await r.voice.enroll()
    await r.step(0.5)
    await r.step(2)
    r.voice.cancel('面板上按了停')
    expect(r.recorder().sent).toContain('reccancel h1')
    await r.recorded('不要了')
    await r.step(60)
    expect(r.segments()).toHaveLength(1)
    expect((await r.voice.status()).phase).toBeUndefined()
    expect(r.stored().devices['测试麦克风']!.date).toBe('旧')
    expect(r.hold).toHaveBeenLastCalledWith('voiceprint', false)
  })

  it('does not start twice', async () => {
    const r = rig()
    await r.voice.enroll()
    expect(await r.voice.enroll()).toEqual({ ok: false, why: '正在录' })
  })

  it('does not start while you speak', async () => {
    const r = rig()
    r.state.keyDown = true
    expect(await r.voice.enroll()).toEqual({ ok: false, why: '正在听别的，等一下再录' })
    expect(r.hold).not.toHaveBeenCalled()
  })

  it('stops when the microphone changes in the middle', async () => {
    const r = rig()
    await r.voice.enroll()
    await r.step(0.5)
    r.state.device = 'Test Headphones'
    await r.step(2)
    expect(r.segments()).toHaveLength(0)
    expect((await r.last())?.msg).toContain('换了麦克风')
  })

  it('keeps the old one when the microphone changes during the last sentence', async () => {
    const r = rig()
    await r.voice.enroll()
    await r.step(0.5)
    for (const index of VOICEPRINT_LINES.keys()) {
      await r.step(2)
      if (index === VOICEPRINT_LINES.length - 1)
        r.state.device = 'Test Headphones'
      await r.recorded()
      await r.step(0.6)
    }
    expect((await r.last())?.msg).toContain('换了麦克风')
  })

  it('stops when a segment breaks off', async () => {
    const r = rig()
    await r.voice.enroll()
    await r.step(0.5)
    await r.step(2)
    await r.recorded('进程停了')
    expect((await r.last())?.msg).toContain('录音断了（进程停了）')
  })

  it('tells why it could not be computed', async () => {
    const r = rig()
    r.state.embed = async () => {
      throw new Error('声纹小程序起不来')
    }
    await r.voice.enroll()
    await r.recordAll()
    expect((await r.last())?.msg).toBe('声纹没算成：声纹小程序起不来')
    expect(r.stored().devices['测试麦克风']!.date).toBe('旧')
  })

  it('says why it cannot record, and still lets you download the model', async () => {
    const r = rig()
    r.state.blocked = '语音小程序还没装好'
    expect(await r.voice.status()).toMatchObject({ ready: false, blocked: '语音小程序还没装好', last: { ok: false, msg: '语音小程序还没装好' } })
    expect(await r.voice.enroll()).toEqual({ ok: false, why: '录不了：语音小程序还没装好' })
    r.voiceFiles.sizes.delete(PATHS.model)
    expect(r.voice.download()).toEqual({ ok: true })
  })
})

describe('the voiceprint of each microphone', () => {
  it('lists the recorded ones and has none for another microphone', async () => {
    const r = rig({ version: 2, devices: { '耳机': OLD.devices['耳机'] } })
    const status = await r.voice.status()
    expect(status.profile).toBeUndefined()
    expect(status.devices.map(device => device.name)).toEqual(['耳机'])
  })

  it('reads a file of the first version as an unknown device', async () => {
    const r = rig({ date: '第一版', n: 5, emb: [1, 0] })
    expect((await r.voice.status()).devices.map(device => device.name)).toEqual(['未知设备'])
  })

  it('deletes one and keeps the others; without any there is no file', async () => {
    const r = rig()
    expect(r.voice.forget('耳机')).toEqual({ ok: true })
    expect(Object.keys(r.stored().devices)).toEqual(['测试麦克风'])
    expect(r.restart).toHaveBeenCalledTimes(1)
    expect(r.voice.forget('耳机')).toEqual({ ok: false, why: '没有这一份' })
    expect(r.voice.forget('测试麦克风')).toEqual({ ok: true })
    expect(r.voiceFiles.content.has(PATHS.profile)).toBe(false)
  })

  it('takes the normalized mean', () => {
    const { mean, likeness } = meanVoice([[1, 0], [0, 1]])
    expect(mean[0]).toBeCloseTo(Math.SQRT1_2)
    expect(likeness).toEqual([0.707, 0.707])
  })
})

describe('the download of the speaker model', () => {
  async function downloaded(size: number, sha256: string) {
    const r = rig()
    r.voiceFiles.sizes.delete(PATHS.model)
    expect(r.voice.download()).toEqual({ ok: true })
    expect((await r.voice.status()).phase).toBe('download')
    r.voiceFiles.sizes.set(PART, size)
    r.voiceFiles.hashes.set(PART, sha256)
    r.state.download!(true)
    await settle()
    return r
  }

  it('takes its place when the size and the SHA-256 are right', async () => {
    const r = await downloaded(SPEAKER_MODEL.bytes, SPEAKER_MODEL.sha256)
    expect((await r.voice.status()).model).toBe(true)
  })

  it('is thrown away with another size or other bytes', async () => {
    for (const [size, sha256] of [[10, SPEAKER_MODEL.sha256], [SPEAKER_MODEL.bytes, 'other']] as const) {
      const r = await downloaded(size, sha256)
      expect((await r.voice.status()).model).toBe(false)
      expect(r.voiceFiles.removed).toContain(PART)
      expect((await r.last())?.msg).toContain('没下成')
    }
  })
})

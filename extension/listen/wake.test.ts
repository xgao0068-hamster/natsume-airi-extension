/** `natsume-listen/wake_spec.lua`: when the name call listens, waits, or stops, and what the status says. */
import type { ModelPins } from './keyword-model'

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { createEarsRig, PATHS } from './ears-test-support'
import { createKeywordModel } from './keyword-model'
import { SETTLE } from './mic'
import { wakeCommand } from './wake'

function armed(options: Parameters<typeof createEarsRig>[0] = {}) {
  const r = createEarsRig(options)
  r.ears.wake.arm()
  r.up()
  return r
}

describe('the rules of the name call', () => {
  it('starts nothing before it is armed, and says that it is starting', () => {
    const r = createEarsRig()
    r.ears.wake.sync()
    expect(r.recorders).toHaveLength(0)
    expect(r.ears.wake.statusText()).toBe('正在起来')
  })

  it('starts the recorder with the words, the sensitivity, and the frames', () => {
    const r = createEarsRig({ config: { wakeFrames: 2 } })
    r.ears.wake.arm()
    const recorder = r.recorder()
    expect(recorder.option('--words')).toBe('夏目,natsume')
    expect(recorder.option('--threshold')).toBe('0.3')
    expect(recorder.option('--frames')).toBe('2')
    expect(recorder.option('--wake')).toBe('off')
    expect(recorder.option('--aec')).toBe('on')
    expect(recorder.sent).toContain('wake on')
    expect(r.ears.wake.statusText()).toBe('正在起来')
    recorder.say({ ready: 900 })
    expect(r.ears.wake.statusText()).toBe('正在起来')
    recorder.say({ wakeReady: 250, words: ['夏目'] })
    expect(r.ears.wake.statusText()).toBe('在听')
  })

  it('holds with wake off, keeps the process, and listens again after', () => {
    const r = armed()
    const recorder = r.recorder()
    recorder.sent.length = 0
    r.ears.wake.hold('command', true)
    expect(recorder.sent).toEqual(['wake off'])
    expect(recorder.running).toBe(true)
    expect(r.ears.wake.statusText()).toContain('暂停：命令模式在录')
    r.ears.wake.hold('keys', true)
    expect(r.ears.wake.statusText()).toContain('按着右 ⌥ 在录')
    r.ears.wake.hold('command', false)
    r.ears.wake.hold('keys', false)
    expect(recorder.sent).toEqual(['wake off', 'wake on'])
    // The model is loaded already: the recorder says nothing more.
    expect(r.ears.wake.statusText()).toBe('在听')
  })

  it('keeps the process when the model cannot be read, so that it can still record', () => {
    const r = createEarsRig()
    r.ears.wake.arm()
    r.recorder().say({ ready: 900 })
    r.recorder().say({ wakeError: 'model', detail: 'model' })
    expect(r.ears.wake.statusText()).toBe('出错了：模型读不了')
    expect(r.recorder().running).toBe(true)
  })

  it('says that the permission is missing after 3 s of silence, until there is sound', () => {
    const r = armed()
    r.recorder().say({ silent: true })
    expect(r.ears.wake.statusText()).toContain('没有麦克风权限')
    r.recorder().say({ silent: false })
    expect(r.ears.wake.statusText()).toBe('在听')
  })

  it('stops the process in a meeting, and starts it 3 s after', () => {
    const r = armed()
    const first = r.recorder()
    r.ears.wake.setMeeting(true)
    expect(first.stopped).toBe(true)
    expect(r.ears.wake.statusText()).toBe('停了：开会')
    expect(r.logs).toContainEqual({ event: 'wake.state', fields: { state: '停了：开会' } })
    r.ears.wake.setMeeting(false)
    r.time.advance(2.5)
    expect(r.recorder()).toBe(first)
    r.time.advance(0.5)
    expect(r.recorder()).not.toBe(first)
    expect(r.recorder().running).toBe(true)
  })

  it('stops while the screen is locked and while a meeting application runs', () => {
    const r = armed()
    r.ears.wake.setLocked(true)
    r.ears.wake.setMeetingApp(true)
    expect(r.recorder().stopped).toBe(true)
    r.ears.wake.woke()
    expect(r.ears.wake.statusText()).toBe('停了：会议软件开着')
    r.ears.wake.setMeetingApp(false)
    expect(r.recorder().running).toBe(true)
  })

  it('keeps the recorder when the default microphone changes, and hears the name on the new one', () => {
    const r = armed()
    const first = r.recorder()
    const heard: unknown[] = []
    r.ears.wake.onHit = word => heard.push(word)
    // The recorder opens the new default itself, and says that it is ready again.
    first.say({ reopen: 'device' })
    first.say({ ready: 300 })
    expect(first.stopped).toBe(false)
    expect(r.recorder()).toBe(first)
    expect(r.recorders).toHaveLength(1)
    expect(r.ears.wake.statusText()).toBe('在听')
    // This line comes from the new device.
    first.say({ hit: '夏目', stream: '/home/user/w0.wav' })
    expect(heard).toEqual(['夏目'])
  })

  it('hands a hit on with the file that is written, and ends the file when told', () => {
    const r = armed()
    const heard: unknown[] = []
    const ended: string[] = []
    r.ears.wake.onHit = (word, _, stream) => heard.push([word, stream])
    r.ears.wake.onStreamEnd = end => ended.push(end.path)
    r.recorder().say({ hit: '夏目', score: null, stream: '/home/user/w1.wav' })
    expect(heard).toEqual([['夏目', '/home/user/w1.wav']])
    expect(r.ears.wake.statusText()).toBe('在录：叫了夏目')
    r.ears.wake.endStream()
    expect(r.recorder().sent).toContain('endstream')
    r.streamEnd('/home/user/w1.wav')
    expect(ended).toEqual(['/home/user/w1.wav'])
    expect(r.ears.wake.statusText()).toBe('在听')
  })

  it('ignores a hit while it is held, ends its file, and deletes it', () => {
    const r = armed()
    const heard: unknown[] = []
    r.ears.wake.onHit = word => heard.push(word)
    r.ears.wake.hold('keys', true)
    r.recorder().say({ hit: '夏目', stream: '/home/user/w2.wav' })
    expect(heard).toEqual([])
    expect(r.recorder().sent).toContain('endstream')
    r.streamEnd('/home/user/w2.wav')
    expect(r.removed).toContain('/home/user/w2.wav')
  })

  it('ignores a hit while she speaks, and while somebody records', () => {
    const r = armed()
    r.state.speaking = true
    r.recorder().say({ hit: '夏目', stream: '/home/user/w3.wav' })
    r.state.speaking = false
    r.state.keyDown = true
    r.recorder().say({ hit: '夏目', stream: '/home/user/w4.wav' })
    expect(r.lives).toHaveLength(0)
    expect(r.logs.filter(line => line.event === 'wake.ignore').map(line => line.fields.why)).toEqual(['她在说话', '在录音'])
  })

  it('says that it is off when the name call is off', () => {
    const r = createEarsRig({ config: { wake: false } })
    r.ears.wake.arm()
    expect(r.ears.wake.statusText()).toBe('关着')
    expect(r.recorders).toHaveLength(0)
  })

  it('gives the voiceprint to the recorder only with both files, and says once why not', () => {
    const bare = armed()
    expect(bare.recorder().option('--voiceprint')).toBeUndefined()
    bare.voiceFiles.sizes.set(PATHS.model, 1)
    bare.ears.wake.restart()
    expect(bare.recorder().option('--voiceprint')).toBeUndefined()
    bare.voiceFiles.sizes.set(PATHS.profile, 1)
    bare.ears.wake.restart()
    expect(bare.recorder().option('--voiceprint')).toBe(PATHS.model)
    expect(bare.recorder().option('--profile')).toBe(PATHS.profile)
    expect(bare.recorder().option('--vp-threshold')).toBe('0.3')
    bare.wakeConfig.voiceprint = false
    bare.ears.settingsChanged()
    expect(bare.recorder().option('--voiceprint')).toBeUndefined()
  })

  it('starts again for other words and other settings, and only then', () => {
    const r = armed()
    r.ears.settingsChanged()
    r.ears.wake.vocabularyChanged()
    expect(r.recorders).toHaveLength(1)
    r.state.words = ['夏目']
    r.ears.wake.vocabularyChanged()
    expect(r.recorder().option('--words')).toBe('夏目')
    r.wakeConfig.wakeSense = 'high'
    r.ears.settingsChanged()
    expect(r.recorder().option('--threshold')).toBe('0.15')
    expect(r.recorders).toHaveLength(3)
  })
})

describe('the start and the stop of the echo cancellation', () => {
  it('asks her to wait around the start, the first sound, and the stop', () => {
    const r = createEarsRig()
    r.ears.wake.arm()
    expect(r.holds).toEqual([SETTLE.start])
    r.recorder().say({ ready: 900 })
    expect(r.holds).toEqual([SETTLE.start, SETTLE.ready])
    r.wakeConfig.wake = false
    r.ears.wake.sync()
    expect(r.holds).toEqual([SETTLE.start, SETTLE.ready, SETTLE.stop])
  })

  it('records without it when listen.aec is off, and does not touch her voice', () => {
    // Changed: the recorder itself records without cancellation, there is no ffmpeg.
    const r = createEarsRig({ config: { aec: false } })
    r.ears.wake.arm()
    expect(r.recorder().option('--aec')).toBe('off')
    r.recorder().say({ ready: 900 })
    r.ears.wake.restart()
    expect(r.holds).toEqual([])
  })

  it('waits for her to finish before it opens the microphone for the name call', () => {
    const r = createEarsRig()
    r.state.speakingLeft = 3
    r.ears.wake.arm()
    expect(r.recorders).toHaveLength(0)
    expect(r.ears.wake.statusText()).toBe('正在起来：等她说完')
    r.ears.wake.sync()
    expect(r.time.pending).toBe(1)
    r.state.speakingLeft = 0
    r.time.advance(3.2)
    expect(r.recorder().running).toBe(true)
    expect(r.holds[0]).toBe(SETTLE.start)
  })

  it('drops that wait when the name call is turned off', () => {
    const r = createEarsRig()
    r.state.speakingLeft = 3
    r.ears.wake.arm()
    r.wakeConfig.wake = false
    r.ears.wake.sync()
    expect(r.ears.wake.statusText()).toBe('关着')
    expect(r.time.pending).toBe(0)
  })
})

describe('the keyword model', () => {
  it('does not count with a file that is missing, cut, or changed at the same length', async () => {
    const root = await mkdtemp(join(tmpdir(), 'natsume-kws-'))
    try {
      const content = 'weights'
      const file = { name: '', size: content.length, sha256: createHash('sha256').update(content).digest('hex') }
      const pins: ModelPins = {
        directory: 'model',
        files: { encoder: { ...file, name: 'encoder' }, decoder: { ...file, name: 'decoder' }, joiner: { ...file, name: 'joiner' } },
      }
      const directory = join(root, pins.directory)
      await mkdir(directory)
      const modelDir = createKeywordModel(root, pins)
      const paths = Object.values(pins.files).map(item => join(directory, item.name))
      for (const path of paths)
        await writeFile(path, content)
      expect(modelDir()).toBe(directory)
      for (const path of paths) {
        await rm(path)
        expect(modelDir()).toBeUndefined()
        await writeFile(path, content)
        await truncate(path, 1)
        expect(modelDir()).toBeUndefined()
        await writeFile(path, 'WEIGHTS')
        expect(modelDir()).toBeUndefined()
        await writeFile(path, content)
        expect(modelDir()).toBe(directory)
      }
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('says why when it is not there', () => {
    const r = createEarsRig()
    r.state.modelDir = undefined
    r.ears.wake.arm()
    expect(r.ears.wake.statusText()).toBe('出错了：找不到模型')
    expect(r.recorders).toHaveLength(0)
  })
})

describe('the switch of her menu', () => {
  it('reads wake:on, wake:off, and wake, and no other command', () => {
    expect(wakeCommand('wake:on', false)).toBe(true)
    expect(wakeCommand('wake:off', true)).toBe(false)
    expect(wakeCommand('wake', true)).toBe(false)
    expect(wakeCommand('wake', false)).toBe(true)
    expect(wakeCommand('bigger', true)).toBeUndefined()
    expect(wakeCommand(undefined, true)).toBeUndefined()
  })
})

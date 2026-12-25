/**
 * `natsume-listen/listen_wake_spec.lua`: from a hit to the command. The recorder, the recognizer, and the
 * volume are fakes; the rules, the preview, and the turn are the real ones.
 */
import { describe, expect, it } from 'vitest'

import { createEarsRig } from './ears-test-support'
import { NAME_ONLY_LINE } from './wake-call'

function rig(options: Parameters<typeof createEarsRig>[0] = {}) {
  const r = createEarsRig(options)
  const opened = (): boolean => r.calls.includes('open Safari')
  const nameOnly = (): boolean => r.calls.includes(`react failure ${NAME_ONLY_LINE}`)
  /** The preview runs out. */
  const runPreview = (): void => r.time.advance(1)
  return Object.assign(r, { opened, nameOnly, runPreview })
}

describe('the call by name', () => {
  it('takes "夏目，打开 Safari" in one breath: the words show, a preview, then it opens', () => {
    const r = rig()
    const { live, path } = r.hit()
    expect(r.calls).toContain('turn listen_start')
    expect(r.calls).toContain('listening 在听…')
    live.say('夏目，打开 Safari')
    r.finish(path, '夏目，打开 Safari。')
    expect(r.recorder().sent).toContain('endstream')
    expect(r.nameOnly()).toBe(false)
    r.runPreview()
    expect(r.opened()).toBe(true)
    expect(r.banked).toEqual([{ file: path, text: '夏目，打开 Safari。', engine: 'fake', error: undefined }])
  })

  it('takes the sentence after a pause behind the name, when it comes before 1.5 s', () => {
    const r = rig()
    const { live, path } = r.hit()
    live.say('夏目。')
    r.time.advance(1)
    live.say('夏目。打开 Safari')
    r.time.advance(0.5)
    expect(r.nameOnly()).toBe(false)
    r.finish(path, '夏目。打开 Safari。')
    r.runPreview()
    expect(r.opened()).toBe(true)
  })

  it('says after 1.5 s of the name alone that the launcher is off, and closes the file', () => {
    const r = rig()
    const { live } = r.hit()
    live.say('夏目')
    r.time.advance(1)
    r.time.advance(0.25)
    expect(r.nameOnly()).toBe(false)
    r.time.advance(0.25)
    expect(r.nameOnly()).toBe(true)
    expect(r.calls).toContain('turn cancel')
    expect(live.cancelled).toBe(true)
    expect(r.recorder().sent).toContain('endstream')
    expect(r.ears.call.active()).toBe(false)
  })

  it('does nothing and says nothing for a sentence that does not start with a wake word', () => {
    const r = rig()
    const { live, path } = r.hit()
    live.say('我跟夏目说过')
    r.finish(path, '我跟夏目说过。')
    r.runPreview()
    expect(r.calls.filter(call => /^(?:open|react|preview)/.test(call))).toEqual([])
  })

  it('takes a name that a local engine wrote by its sound', () => {
    const r = rig()
    for (const text of ['夏末打开 Safari', '下部打开 Safari', '演示误读，打开 Safari'])
      expect(r.split(text, undefined, true)?.rest).toBe('打开 Safari')
  })

  it('takes "项目" for the name', () => {
    const r = rig()
    const { live, path } = r.hit()
    live.say('项目打开 Safari')
    r.finish(path, '项目打开 Safari。')
    r.runPreview()
    expect(r.opened()).toBe(true)
  })

  it('closes quietly after 4 s without a word', () => {
    const r = rig()
    const { live } = r.hit()
    r.time.advance(4)
    expect(r.calls).toContain('turn cancel')
    expect(r.nameOnly()).toBe(false)
    expect(live.cancelled).toBe(true)
    expect(r.recorder().sent).toContain('endstream')
  })

  it('ends a sentence after wakeHear seconds', () => {
    const r = rig()
    const { live } = r.hit()
    // Words keep coming, so no pause ends it.
    for (let piece = 0; piece < 25; piece++) {
      live.say('夏目打开', `${piece}`)
      r.time.advance(0.9)
    }
    expect(r.calls).toContain('turn listen_end')
    live.finished!.done({ text: '夏目打开 Safari', engine: 'fake' })
    expect(r.logs.find(line => line.event === 'wake.check')?.fields.done).toBe('太长')
  })

  it('goes on when the file never ends, one second after', () => {
    const r = rig()
    const { live } = r.hit()
    live.say('夏目打开 Safari')
    r.time.advance(1)
    expect(live.finished).toBeUndefined()
    r.time.advance(1)
    expect(live.finished).toBeDefined()
  })

  it('tells of a recognition that failed, and says nothing of silence', () => {
    const r = rig()
    const first = r.hit()
    first.live.say('夏目打开')
    r.finish(first.path, '', { error: 'no_speech' })
    expect(r.calls.filter(call => call.startsWith('tip '))).toEqual([])
    const second = r.hit()
    second.live.say('夏目打开')
    r.finish(second.path, '', { error: 'engine' })
    expect(r.calls).toContain('tip 没听清，再说一次')
    expect(r.ears.call.active()).toBe(false)
  })

  it('stops for a recording of the key, and ignores a hit while the key is held', () => {
    const r = rig()
    const { live } = r.hit()
    expect(r.ears.mic.open('keys').ok).toBe(true)
    expect(live.cancelled).toBe(true)
    expect(r.ears.call.active()).toBe(false)
    expect(r.recorder().sent.findIndex(line => line === 'endstream'))
      .toBeLessThan(r.recorder().sent.findIndex(line => line.startsWith('rec ')))
    r.state.keyDown = true
    r.recorder().say({ hit: '夏目', stream: '/home/user/rec/wake/later.wav' })
    expect(r.lives).toHaveLength(1)
  })

  it('stops when the name call is turned off', () => {
    const r = rig()
    const { live } = r.hit()
    r.wakeConfig.wake = false
    r.ears.settingsChanged()
    expect(live.cancelled).toBe(true)
    expect(r.ears.call.active()).toBe(false)
  })
})

describe('the volume while you speak after the name', () => {
  it('stays by default', () => {
    const r = rig()
    r.hit()
    expect(r.wakeConfig.wakeDuck).toBe(1)
    expect(r.volume.volume).toBe(80)
  })

  it('goes to three tenths, and back before the command runs', () => {
    const r = rig({ config: { wakeDuck: 0.3 } })
    const { live, path } = r.hit()
    expect(r.volume.volume).toBe(24)
    live.say('夏目，打开 Safari')
    r.finish(path, '夏目，打开 Safari。')
    expect(r.volume.volume).toBe(80)
  })

  it('goes back before she speaks about the name alone', () => {
    const r = rig({ config: { wakeDuck: 0.3 } })
    r.volume.volume = 60
    const { live } = r.hit()
    expect(r.volume.volume).toBe(18)
    live.say('夏目')
    r.time.advance(1)
    r.time.advance(0.5)
    expect(r.volume.volume).toBe(60)
  })

  it('stays where you put it meanwhile', () => {
    const r = rig({ config: { wakeDuck: 0.3 } })
    r.volume.volume = 50
    r.hit()
    r.volume.volume = 40
    r.time.advance(4)
    expect(r.volume.volume).toBe(40)
  })

  it('is not touched when the sound is muted', () => {
    const r = rig({ config: { wakeDuck: 0.3 } })
    r.volume.muted = true
    r.hit()
    expect(r.volume.volume).toBe(80)
  })
})

describe('a local Whisper', () => {
  /** A call whose pieces come from a local Whisper. */
  function local() {
    const r = rig()
    const { live, path } = r.hit()
    live.localWhisper = true
    return { ...r, heard: live, path }
  }

  it('takes a first short piece for the name, also when it is written as something else', () => {
    const r = local()
    r.heard.piece('演示误读!', 0.5)
    expect(r.calls).not.toContain('turn cancel')
    r.heard.piece('演示误读!打开 Safari', 0.9)
    r.streamEnd(r.path)
    r.heard.finished!.done({ text: '演示误读!打开 Safari', engine: 'whisper' })
    r.runPreview()
    expect(r.opened()).toBe(true)
  })

  it('waits a second longer when the first piece has no word', () => {
    const r = local()
    r.heard.piece('', 0.4)
    r.time.advance(2.4)
    expect(r.calls).not.toContain('turn cancel')
    expect(r.nameOnly()).toBe(false)
    r.time.advance(0.2)
    expect(r.nameOnly()).toBe(true)
  })

  it('recognizes the whole recording after 4 s without a word, and finds the name by its sound', () => {
    const r = local()
    r.time.advance(4)
    expect(r.calls).not.toContain('turn cancel')
    r.streamEnd(r.path)
    r.heard.finished!.done({ text: '下幕打开 Safari', engine: 'whisper' })
    r.runPreview()
    expect(r.opened()).toBe(true)
  })

  it('says the line when the whole recording has the name alone (#273)', () => {
    const r = local()
    r.time.advance(4)
    r.streamEnd(r.path)
    r.heard.finished!.done({ text: '夏目。', engine: 'whisper' })
    expect(r.nameOnly()).toBe(true)
    expect(r.ears.call.active()).toBe(false)
  })

  it('takes the pieces without the first one when the whole pass lost the name', () => {
    const r = local()
    r.heard.piece('Chamu!', 0.5)
    r.heard.piece('Chamu!打开 Safari', 0.9)
    r.streamEnd(r.path)
    r.heard.finished!.done({ text: '音乐，打开 Safari', parts: 'Chamu!打开 Safari', engine: 'whisper' })
    r.runPreview()
    expect(r.opened()).toBe(true)
  })

  it('does nothing for a long first piece without the name', () => {
    const r = local()
    r.heard.piece('我跟你说一下今天的事情', 2.5)
    r.streamEnd(r.path)
    r.heard.finished!.done({ text: '我跟你说一下今天的事情', engine: 'whisper' })
    r.runPreview()
    expect(r.calls.filter(call => /^(?:open|react|preview)/.test(call))).toEqual([])
  })
})

describe('the sentences of the name call that the rules know', () => {
  it('takes "暂贴" for pause', () => {
    const r = rig()
    const label = (text: string): string | undefined => {
      const judged = r.judge(text)
      return judged.kind === 'none' ? undefined : judged.label
    }
    expect(label('暂贴')).toBe(label('暂停'))
  })

  it('drops the wake word of a sentence of the key too', () => {
    const r = rig()
    expect(r.does('夏目，变大')).toContain('command bigger')
    expect(r.judge('夏目，打开 Safari')).toMatchObject({ kind: 'do', label: '打开 Safari' })
    expect(r.judge('夏目，帮我把你自己变大一点').kind).toBe('do')
    expect(r.judge('帮我把你自己变大一点').kind).toBe('none')
    expect(r.judge('夏目').kind).toBe('none')
  })
})

describe('what the log of the name call holds', () => {
  it('has no wake word, no words that were heard, and no name of a device', () => {
    const r = rig({ config: { wakeDuck: 0.3 } })
    r.hit().live.say('夏目')
    r.time.advance(1)
    r.time.advance(0.5)
    const { live, path } = r.hit()
    r.recorder().say({ device: 'Test Headphones' })
    live.say('夏目，打开 Safari')
    r.finish(path, '夏目，打开 Safari。')
    r.runPreview()
    r.ears.wake.hold('keys', true)
    r.recorder().say({ hit: '夏目', stream: '/home/user/rec/wake/held.wav' })
    r.recorder().say({ reject: 'natsume', voice: 0.1 })
    const written = JSON.stringify(r.logs.filter(line => line.event !== 'wake.state'))
    for (const word of ['夏目', 'natsume', 'Safari', 'Test Headphones'])
      expect(written).not.toContain(word)
    expect(r.logs.some(line => line.event === 'wake.reject')).toBe(true)
  })
})

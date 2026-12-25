/** The client of the helpers, with the cases of `asr_pipe_spec.lua`, and the two engines. */
import { describe, expect, it } from 'vitest'

import { FakeTime } from '../../watch/test-support'
import { nativeSenseVoice, nativeWhisper } from './engines'
import { LineHelper } from './helper'
import { fakeSpawn, settle } from './test-support'

function setup() {
  const time = new FakeTime()
  const processes = fakeSpawn()
  let model = 'first'
  const helper = new LineHelper({
    spawn: processes.spawn,
    time,
    command: 'natsume-speech',
    args: () => ['--model', model],
    readySeconds: 90,
  })
  return { time, processes, helper, setModel: (next: string) => { model = next } }
}

async function ready(processes: ReturnType<typeof fakeSpawn>, at = 0): Promise<void> {
  await settle()
  processes.children[at]!.say({ ready: true })
  await settle()
}

describe('the client of a helper', () => {
  it('writes nothing to a process that ended before its exit was told', async () => {
    const { processes, helper } = setup()
    void helper.start()
    await ready(processes)
    processes.children[0]!.gone = true
    await expect(helper.request({ path: 'a.wav' }, 15)).rejects.toMatchObject({ reason: 'exit' })
    expect(processes.children[0]!.written).toEqual([])
  })

  it('writes to a live process, and ends it at once when it is closed', async () => {
    const { processes, helper } = setup()
    const answer = helper.request({ path: 'a.wav' }, 15)
    const failed = expect(answer).rejects.toMatchObject({ reason: 'closed' })
    await ready(processes)
    expect(processes.children[0]!.requests).toEqual([{ path: 'a.wav' }])
    helper.close()
    expect(processes.children[0]!.killed).toBe(true)
    await failed
  })

  it('sends one request at a time, in order', async () => {
    const { processes, helper } = setup()
    const first = helper.request({ path: 'a.wav' }, 15)
    const second = helper.request({ path: 'b.wav' }, 15)
    await ready(processes)
    const child = processes.children[0]!
    expect(child.requests).toEqual([{ path: 'a.wav' }])
    child.say({ text: 'a' })
    await settle()
    expect(child.requests).toEqual([{ path: 'a.wav' }, { path: 'b.wav' }])
    child.say({ text: 'b' })
    expect(await first).toEqual({ text: 'a' })
    expect(await second).toEqual({ text: 'b' })
    expect(processes.children).toHaveLength(1)
  })

  it('fails with the error of a program that could not start, and starts it again next time', async () => {
    const { processes, helper } = setup()
    const failed = expect(helper.start()).rejects.toMatchObject({ reason: 'model' })
    processes.children[0]!.say({ error: 'model' })
    await failed
    expect(helper.running).toBe(false)
    void helper.start()
    expect(processes.children).toHaveLength(2)
  })

  it('ends a process that does not answer, so that a late answer is not taken for the next', async () => {
    const { time, processes, helper } = setup()
    const failed = expect(helper.request({ path: 'a.wav' }, 15)).rejects.toMatchObject({ reason: 'timeout' })
    await ready(processes)
    time.advance(15)
    await failed
    expect(processes.children[0]!.killed).toBe(true)
  })

  it('starts again with other arguments, and takes no line of the old process', async () => {
    const { processes, helper, setModel } = setup()
    void helper.start()
    await ready(processes)
    setModel('second')
    const answer = helper.request({ path: 'a.wav' }, 15)
    await ready(processes, 1)
    expect(processes.children[0]!.killed).toBe(true)
    processes.children[0]!.say({ text: 'old' })
    processes.children[1]!.say({ text: 'new' })
    expect(await answer).toEqual({ text: 'new' })
  })
})

describe('the engines', () => {
  const check = async (): Promise<undefined> => undefined

  it('starts SenseVoice with its model, its language, and a small allocator', async () => {
    const processes = fakeSpawn()
    const engine = nativeSenseVoice({ spawn: processes.spawn, time: new FakeTime(), program: 'natsume-speech', modelDir: () => '/models/sv', language: () => 'zh', check })
    void engine.warm()
    expect(processes.calls).toEqual([{
      command: 'natsume-speech',
      args: ['--sensevoice', '--model', '/models/sv', '--language', 'zh'],
      options: { env: { MallocSpaceEfficient: '1' } },
    }])
    engine.unload()
    expect(processes.children[0]!.killed).toBe(true)
    expect(engine.loaded).toBe(false)
  })

  it('waits for Whisper to load, and hands it the hint and the retry', async () => {
    const processes = fakeSpawn()
    const engine = nativeWhisper({ spawn: processes.spawn, time: new FakeTime(), program: 'natsume-whisper', model: () => '/models/w.bin', check })
    const heard = engine.recognize('a.wav', { hint: 'h', retry: true })
    await ready(processes)
    expect(processes.calls[0]!.args).toEqual(['--model', '/models/w.bin'])
    expect(processes.children[0]!.requests).toEqual([{ path: 'a.wav', hint: 'h', retry: true }])
    processes.children[0]!.say({ text: '好', ms: 3 })
    expect(await heard).toEqual({ text: '好', ms: 3 })
  })

  it.each([
    [{ error: 'made_up' }, 'made_up'],
    [{ error: 'no_speech' }, 'no_speech'],
    [{ error: 'model' }, 'asr_error'],
  ])('keeps the errors of Whisper, and marks a failure of the program (%o)', async (line, error) => {
    const processes = fakeSpawn()
    const engine = nativeWhisper({ spawn: processes.spawn, time: new FakeTime(), program: 'w', model: () => 'm', check })
    const heard = engine.recognize('a.wav')
    await ready(processes)
    processes.children[0]!.say(line)
    expect((await heard).error).toBe(error)
  })
})

import type { Helper } from '../watch/helpers'
import type { ListenOutbound } from './messages'
import type { ListenSystem } from './host'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { fakeSpawn, settle } from './asr/test-support'
import { FakeRecorder, fakeVoiceFiles, WAKE_VOCABULARY } from './ears-test-support'
import { ALIVE_SECONDS, startHost } from './host'
import { memoryFiles, VOCABULARY_PATH } from './test-support'

const GRANTED = { microphone: 'granted', input: 'granted', accessibility: 'denied' }

function rig(permissions: Record<string, string> = GRANTED) {
  const time = new FakeTime()
  const sent: ListenOutbound[] = []
  const recorders: FakeRecorder[] = []
  const helpers: { keys: FakeHelper[], tip: FakeHelper[] } = { keys: [], tip: [] }
  let meetingApp: (open: boolean) => void = () => {}
  const helper = (list: FakeHelper[]) => (line: (line: string) => void, gaveUp: () => void): Helper => {
    const item: FakeHelper = { sent: [], stopped: false, line, gaveUp }
    list.push(item)
    return {
      send: text => void item.sent.push(text),
      stop: () => {
        item.stopped = true
      },
    }
  }
  const system: ListenSystem = {
    time,
    date: () => new Date(time.now() * 1000),
    send: message => void sent.push(message),
    home: '/home/user',
    helpers: { speech: 'speech', whisper: 'whisper', tip: 'tip', keys: 'keys', permission: 'permission', sense: 'sense' },
    exists: () => true,
    mkdir: () => {},
    remove: () => {},
    run: async () => ({ code: 0, stdout: JSON.stringify(permissions) }),
    spawnRecorder: (args, events) => {
      const recorder = new FakeRecorder([...args], events)
      recorders.push(recorder)
      return {
        send: line => void recorder.sent.push(line),
        stop: () => {
          recorder.stopped = true
        },
      }
    },
    spawnKeys: helper(helpers.keys),
    spawnTip: helper(helpers.tip),
    watchMeetingApp: (on) => {
      meetingApp = on
      return () => {}
    },
    spawn: fakeSpawn().spawn,
    openSocket: () => new Promise(() => {}),
    fetch: () => new Promise(() => {}),
    readKey: async () => undefined,
    files: memoryFiles({ [VOCABULARY_PATH]: WAKE_VOCABULARY }),
    audioFiles: { readFrom: () => undefined, write: () => {}, remove: () => {} },
    voiceFiles: fakeVoiceFiles().files,
    embed: async () => [],
    download: () => ({ done: new Promise(() => {}), stop: () => {} }),
    currentDevice: async () => undefined,
    output: { read: () => undefined, set: () => false },
    open: async () => true,
    runShortcut: async () => true,
    media: async () => 'done',
    eventsHelper: async () => ({ ok: true, data: {} }),
    watchFile: () => () => {},
    keywordModel: () => '/home/user/models/kws',
    models: {
      path: kind => `/home/user/models/${kind}`,
      problem: async () => undefined,
      download: async () => {},
      downloading: () => false,
      statusText: async () => '',
    },
  }
  const host = startHost(system)
  const state = () => sent.flatMap(message => (message.type === 'listen.state' ? [message] : [])).at(-1)
  const configure = async () => {
    host.handle({ v: 1, type: 'listen.configure', values: {}, files: { vocabulary: VOCABULARY_PATH } })
    await settle()
    await host.idle()
  }
  const active = (on = true) => host.handle({ v: 1, type: 'listen.active', on })
  /** The main layer answers each second. */
  const pass = async (seconds: number) => {
    for (let passed = 0; passed < seconds; passed++) {
      time.advance(1)
      active()
      await settle()
    }
  }
  return { host, time, sent, recorders, helpers, state, configure, active, pass, meetingApp: (open: boolean) => meetingApp(open) }
}

interface FakeHelper {
  sent: string[]
  stopped: boolean
  line: (line: string) => void
  gaveUp: () => void
}

describe('the key and the microphone', () => {
  it('are not used before the main layer says that the extension has `listen`', async () => {
    const r = rig()
    await r.configure()
    expect(r.state()?.ready).toBe(true)
    expect(r.helpers.keys).toHaveLength(0)
    expect(r.recorders).toHaveLength(0)
    r.active()
    r.meetingApp(false)
    expect(r.helpers.keys[0]!.sent).toEqual(['talk on'])
    expect(r.recorders.filter(recorder => recorder.running)).toHaveLength(1)
  })

  // The key helper tells changes only, so no press comes for a key that is down when it starts (PRO-1672).
  it('do nothing with a talk key that is held at the start, and take the next press', async () => {
    const r = rig()
    await r.configure()
    r.active()
    r.meetingApp(false)
    const recordings = () => r.recorders.flatMap(recorder => recorder.sent).filter(line => line.startsWith('rec '))
    const turns = () => r.sent.filter(message => message.type === 'listen.turn')
    r.helpers.keys[0]!.line('{"talk":"up"}')
    await r.pass(1)
    expect(recordings()).toEqual([])
    expect(turns()).toEqual([])
    r.helpers.keys[0]!.line('{"talk":"down"}')
    expect(recordings()).toHaveLength(1)
    await r.pass(1)
    expect(turns()).toMatchObject([{ name: 'listen_start' }])
  })

  it('are let go of a few seconds after the main layer stopped answering', async () => {
    const r = rig()
    await r.configure()
    r.active()
    r.meetingApp(false)
    await r.pass(10)
    expect(r.helpers.keys[0]!.stopped).toBe(false)
    r.time.advance(ALIVE_SECONDS + 1)
    expect(r.helpers.keys[0]!.stopped).toBe(true)
    expect(r.recorders.some(recorder => recorder.running)).toBe(false)
  })

  it('stay closed to the microphone while a meeting application runs', async () => {
    const r = rig()
    await r.configure()
    r.active()
    r.meetingApp(true)
    expect(r.recorders).toHaveLength(0)
  })
})

describe('giving `listen` back', () => {
  it('gives listening back when the current settings have no vocabulary (PRO-1410)', async () => {
    const r = rig()
    await r.configure()
    expect(r.state()?.ready).toBe(true)
    r.active()
    r.meetingApp(false)
    expect(r.recorders.some(recorder => recorder.running)).toBe(true)
    r.host.handle({ v: 1, type: 'listen.configure', values: {} })
    expect(r.helpers.keys[0]!.stopped).toBe(true)
    expect(r.recorders.some(recorder => recorder.running)).toBe(false)
    await settle()
    await r.host.idle()
    expect(r.state()).toMatchObject({ ready: false, why: '还没拿到词表' })
    await r.configure()
    expect(r.state()?.ready).toBe(true)
  })

  it('is not ready without Input Monitoring', async () => {
    const r = rig({ ...GRANTED, input: 'undetermined' })
    await r.configure()
    expect(r.state()).toMatchObject({ ready: false, why: '麦克风或输入监控还没授权' })
    r.active()
    expect(r.helpers.keys).toHaveLength(0)
  })

  for (const name of ['keys', 'tip'] as const) {
    it(`gives up when the ${name} program ended too often`, async () => {
      const r = rig()
      await r.configure()
      r.active()
      r.helpers[name][0]!.gaveUp()
      r.time.advance(0)
      await settle()
      await r.host.idle()
      expect(r.state()?.ready).toBe(false)
      expect(r.helpers.keys[0]!.stopped).toBe(true)
    })
  }

  it('gives up when the recorder ended three times', async () => {
    const r = rig()
    await r.configure()
    r.active()
    r.meetingApp(false)
    for (let exit = 0; exit < 3; exit++) {
      r.recorders.at(-1)!.exit()
      await r.pass(10)
    }
    await r.host.idle()
    expect(r.state()).toMatchObject({ ready: false, why: '录音进程连着退出三次' })
    expect(r.recorders).toHaveLength(3)
  })
})

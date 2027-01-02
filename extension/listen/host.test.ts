import type { Helper } from '../watch/helpers'
import type { ListenOutbound } from './messages'
import type { ListenSystem } from './host'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { fakeSpawn, settle } from './asr/test-support'
import { FakeRecorder, fakeVoiceFiles, WAKE_VOCABULARY } from './ears-test-support'
import { ALIVE_SECONDS, POLL_SECONDS, startHost } from './host'
import { memoryFiles, VOCABULARY_PATH } from './test-support'

const GRANTED = { microphone: 'granted', input: 'granted', accessibility: 'denied' }

function rig(permissions: Record<string, string> = GRANTED) {
  const time = new FakeTime()
  const sent: ListenOutbound[] = []
  const recorders: FakeRecorder[] = []
  const helpers: { keys: FakeHelper[], tip: FakeHelper[] } = { keys: [], tip: [] }
  let meetingApp: (open: boolean) => void = () => {}
  let meetingAppDown: (on: boolean) => void = () => {}
  const helper = (list: FakeHelper[]) => (line: (line: string) => void, retrying: (on: boolean) => void): Helper => {
    const item: FakeHelper = { sent: [], stopped: false, line, retrying }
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
    watchMeetingApp: (on, retrying) => {
      meetingApp = on
      meetingAppDown = retrying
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
  /** What the voice page shows as the state. */
  const status = async () => {
    host.handle({ v: 1, type: 'listen.page', message: { type: 'listenRefresh' } })
    await settle()
    await host.idle()
    return state()!.page.status
  }
  return { host, time, sent, recorders, helpers, state, status, configure, active, pass, meetingApp: (open: boolean) => meetingApp(open), meetingAppDown: (on: boolean) => meetingAppDown(on) }
}

interface FakeHelper {
  sent: string[]
  stopped: boolean
  line: (line: string) => void
  retrying: (on: boolean) => void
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

})

describe('a helper that ends', () => {
  const up = async (permissions?: Record<string, string>) => {
    const r = rig(permissions)
    await r.configure()
    r.active()
    r.meetingApp(false)
    return r
  }

  for (const [name, label] of [['keys', '按键小程序'], ['tip', '提示小程序']] as const) {
    it(`is shown as retried for the ${name} program, and listening goes on`, async () => {
      const r = await up()
      r.helpers[name][0]!.retrying(true)
      expect(await r.status()).toBe(`${label}正在重试`)
      expect(r.state()?.ready).toBe(true)
      expect(r.helpers.keys[0]!.stopped).toBe(false)
      expect(r.recorders.some(recorder => recorder.running)).toBe(true)
      r.helpers[name][0]!.retrying(false)
      expect(await r.status()).not.toContain('重试')
    })
  }

  it('keeps the microphone closed while the meeting watcher is away', async () => {
    const r = await up()
    r.meetingAppDown(true)
    expect(r.recorders.some(recorder => recorder.running)).toBe(false)
    expect(await r.status()).toBe('会议软件的小程序正在重试')
    r.meetingAppDown(false)
    r.meetingApp(false)
    expect(r.recorders.some(recorder => recorder.running)).toBe(true)
    expect(await r.status()).not.toContain('重试')
  })

  it('is tried again for the recorder after ten exits, and listening is back once it comes up', async () => {
    const r = await up()
    for (let exit = 0; exit < 10; exit++) {
      r.recorders.at(-1)!.exit()
      await r.pass(60)
    }
    await r.host.idle()
    expect(r.recorders).toHaveLength(11)
    expect(r.state()?.ready).toBe(true)
    r.recorders.at(-1)!.say({ ready: 100 })
    r.recorders.at(-1)!.say({ wakeReady: 100 })
    expect(await r.status()).toBe('在听')
  })

  it('is not ready while the recorder says that the microphone is not permitted', async () => {
    const permissions = { ...GRANTED }
    const r = await up(permissions)
    permissions.microphone = 'denied'
    r.recorders.at(-1)!.say({ error: 'permission' })
    await settle()
    await r.host.idle()
    expect(r.state()).toMatchObject({ ready: false, why: '麦克风或输入监控还没授权' })
    expect(r.helpers.keys[0]!.stopped).toBe(true)
    permissions.microphone = 'granted'
    await r.pass(POLL_SECONDS)
    await r.host.idle()
    expect(r.state()?.ready).toBe(true)
  })

  it('shows a key program without Input Monitoring like another missing permission', async () => {
    const permissions = { ...GRANTED }
    const r = await up(permissions)
    permissions.input = 'denied'
    r.helpers.keys[0]!.line('{"permission":false}')
    await settle()
    await r.host.idle()
    expect(r.state()).toMatchObject({ ready: false, why: '麦克风或输入监控还没授权' })
    await r.pass(POLL_SECONDS)
    expect(r.helpers.keys).toHaveLength(1)
    permissions.input = 'granted'
    await r.pass(POLL_SECONDS)
    await r.host.idle()
    expect(r.state()?.ready).toBe(true)
    expect(r.helpers.keys).toHaveLength(2)
  })

  it('starts the key program again when it cannot listen although the permission is there', async () => {
    const r = await up()
    const recorders = r.recorders.length
    r.helpers.keys[0]!.line('{"permission":false}')
    await settle()
    await r.host.idle()
    expect(r.helpers.keys[0]!.stopped).toBe(true)
    expect(await r.status()).toBe('按键小程序正在重试')
    await r.pass(POLL_SECONDS)
    expect(r.helpers.keys).toHaveLength(2)
    expect(r.helpers.keys[1]!.sent).toEqual(['talk on'])
    r.helpers.keys[1]!.line('{"permission":true}')
    expect(await r.status()).not.toContain('重试')
    // The microphone was not touched.
    expect(r.recorders).toHaveLength(recorders)
  })
})

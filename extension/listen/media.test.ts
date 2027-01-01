/** `media-control.js` with a system that only writes down what was sent, and the queue around it. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'

import { describe, expect, it } from 'vitest'

import { createMediaControl, parseMediaOutcome } from './media'

const SOURCE = readFileSync(fileURLToPath(new URL('./media-control.js', import.meta.url)), 'utf8')

interface System {
  playing: boolean
  /** The bundle identifier of the player. */
  client?: string
  unreadable?: boolean
  refuses?: boolean
}

/** One run of the script, as `osascript` does it. A command that is sent changes the system. */
function run(system: System, command: string): { out: string, sent: number[] } {
  const sent: number[] = []
  const request = {
    get localIsPlaying() {
      return system.playing
    },
    get localNowPlayingPlayerPath() {
      return { client: system.client ? { bundleIdentifier: system.client } : undefined }
    },
  }
  const context = {
    ObjC: { import: () => {}, unwrap: (value: unknown) => value, bindFunction: () => {} },
    $: Object.assign(() => undefined, {
      NSBundle: { bundleWithPath: () => system.unreadable ? undefined : { load: true, classNamed: () => request } },
      NSThread: { sleepForTimeInterval: () => {} },
      MRMediaRemoteSendCommand: (number: number) => {
        sent.push(number)
        if (system.refuses)
          return false
        if (number === 0)
          system.playing = true
        if (number === 1)
          system.playing = false
        return true
      },
    }),
    command,
  }
  const out = runInNewContext(`${SOURCE}\nrun([command])`, context) as string
  return { out, sent }
}

const PLAYER = 'com.example.player'

describe('media-control.js', () => {
  it('sends play, pause, next, and previous as commands of their own', () => {
    expect(run({ playing: true, client: PLAYER }, 'pause')).toEqual({ out: 'done', sent: [1] })
    expect(run({ playing: false, client: PLAYER }, 'play')).toEqual({ out: 'done', sent: [0] })
    expect(run({ playing: true, client: PLAYER }, 'next')).toEqual({ out: 'done', sent: [4] })
    expect(run({ playing: false, client: PLAYER }, 'prev')).toEqual({ out: 'done', sent: [5] })
  })

  it('never does the opposite: "pause" when stopped and "play" when it plays send nothing', () => {
    expect(run({ playing: false, client: PLAYER }, 'pause')).toEqual({ out: 'idle', sent: [] })
    expect(run({ playing: true, client: PLAYER }, 'play')).toEqual({ out: 'done', sent: [] })
  })

  it('sends nothing without a player, so that none is opened', () => {
    for (const command of ['play', 'pause', 'next', 'prev'])
      expect(run({ playing: false }, command), command).toEqual({ out: 'idle', sent: [] })
  })

  it('sends nothing when the state cannot be read', () => {
    for (const command of ['play', 'pause', 'next', 'prev'])
      expect(run({ playing: true, client: PLAYER, unreadable: true }, command), command).toEqual({ out: 'unknown', sent: [] })
  })

  it('says when the system did not take the command', () => {
    expect(run({ playing: true, client: PLAYER, refuses: true }, 'pause').out).toBe('failed')
  })

  it('looks again for each of two sentences in a row', () => {
    const system = { playing: true, client: PLAYER }
    expect(run(system, 'pause')).toEqual({ out: 'done', sent: [1] })
    expect(run(system, 'pause')).toEqual({ out: 'idle', sent: [] })
    expect(run(system, 'play')).toEqual({ out: 'done', sent: [0] })
  })
})

describe('the queue of media commands', () => {
  it('starts the second command after the first one ended', async () => {
    const started: string[] = []
    let first!: (output: string) => void
    const control = createMediaControl((command) => {
      started.push(command)
      return command === 'pause' ? new Promise(resolve => first = resolve) : Promise.resolve('done\n')
    })
    const pause = control('pause')
    const next = control('next')
    await Promise.resolve()
    expect(started).toEqual(['pause'])
    first('idle\n')
    expect(await pause).toBe('idle')
    expect(await next).toBe('done')
    expect(started).toEqual(['pause', 'next'])
  })

  it('goes on after a run that failed', async () => {
    const control = createMediaControl(command => command === 'pause' ? Promise.reject(new Error('gone')) : Promise.resolve('done'))
    expect(await control('pause')).toBe('failed')
    expect(await control('next')).toBe('done')
    expect(parseMediaOutcome(undefined)).toBe('failed')
  })
})

import { describe, expect, it } from 'vitest'

import type { Ran, SwitchDeps } from './hammerspoon'

import process from 'node:process'

import { BUNDLED_HS, check, off, on, REQUIRED_ITEMS, runProgram } from './hammerspoon'

const DIR = '/home/user/natsume'

interface World {
  files: Map<string, string>
  moved: readonly string[] | undefined
  running: boolean
  autoLaunch: boolean
  /** `hs` is not on the PATH. */
  noHs: boolean
  /** `hs.autoLaunch(false)` does not take. */
  stuckAutoLaunch: boolean
  /** It does not quit from `hs`, only from `killall`. */
  stubborn: boolean
}

function world(change: Partial<World> = {}) {
  const state: World = {
    files: new Map([['body-owner', 'extension\n'], ['launcher-owner', 'raycast\n']]),
    moved: [...REQUIRED_ITEMS],
    running: true,
    autoLaunch: true,
    noHs: false,
    stuckAutoLaunch: false,
    stubborn: false,
    ...change,
  }
  const calls: string[] = []
  const said: string[] = []
  const name = (path: string): string => path.slice(DIR.length + 1)
  const done = (stdout = '', code = 0): Ran => ({ code, stdout })
  const lua = (code: string): Ran => {
    if (!state.running)
      return done('', 75)
    const set = /hs\.autoLaunch\((true|false)?\)/.exec(code)
    if (set) {
      if (set[1] && !(state.stuckAutoLaunch && set[1] === 'false'))
        state.autoLaunch = set[1] === 'true'
      return done(`${state.autoLaunch}\n`)
    }
    if (code.includes(':kill()') && !state.stubborn)
      state.running = false
    return done(code === 'return "ready"' ? 'ready\n' : '')
  }
  const deps: SwitchDeps = {
    dir: DIR,
    askMoved: async () => state.moved,
    readText: async (path) => {
      const text = state.files.get(name(path))
      if (text === undefined)
        throw Object.assign(new Error('missing'), { code: 'ENOENT' })
      return text
    },
    writeText: async (path, text) => {
      calls.push(`write ${name(path)}`)
      state.files.set(name(path), text)
    },
    remove: async (path) => {
      calls.push(`remove ${name(path)}`)
      state.files.delete(name(path))
    },
    run: async (program, args) => {
      if (program === 'hs' && state.noHs)
        return { code: undefined, stdout: '' }
      if (program === 'hs' || program === BUNDLED_HS) {
        expect(args.slice(0, 3)).toEqual(['-a', '-q', '-c'])
        calls.push(`lua ${args[3]}`)
        return lua(args[3]!)
      }
      calls.push([program, ...args].join(' '))
      if (program === '/usr/bin/pgrep')
        return done('', state.running ? 0 : 1)
      if (program === '/usr/bin/killall')
        state.running = false
      if (program === '/usr/bin/open')
        state.running = true
      return done()
    },
    sleep: async () => {},
    say: text => said.push(text),
  }
  const changed = (): string[] => calls.filter(call => !call.startsWith('/usr/bin/pgrep'))
  return { state, deps, said, calls, changed }
}

describe('the check before Hammerspoon is retired', () => {
  it('passes when everything is the extension\'s', async () => {
    expect(await check(world().deps)).toEqual([])
  })

  it('asks for the listening too, even before it is a moved item', () => {
    expect(REQUIRED_ITEMS).toContain('listen')
    expect(REQUIRED_ITEMS).toContain('settings')
    expect(REQUIRED_ITEMS).toContain('typing')
    expect(new Set(REQUIRED_ITEMS).size).toBe(REQUIRED_ITEMS.length)
  })

  it('lists what was not taken over', async () => {
    const moved = REQUIRED_ITEMS.filter(item => item !== 'listen' && item !== 'calendar')
    expect(await check(world({ moved }).deps)).toEqual(['这些还没归扩展：calendar、listen'])
  })

  it('names the permission when the key combinations or the typing were not taken (PRO-1340)', async () => {
    const moved = REQUIRED_ITEMS.filter(item => item !== 'typing')
    expect(await check(world({ moved }).deps)).toEqual(['这些还没归扩展：typing（typing 要先给 AIRI 开「输入监控」）'])
  })

  it('refuses without an answer of the extension', async () => {
    const reasons = await check(world({ moved: undefined }).deps)
    expect(reasons).toHaveLength(1)
    expect(reasons[0]).toContain('扩展没有回答')
  })

  it('refuses while the body or the launcher is Hammerspoon\'s', async () => {
    for (const files of [new Map<string, string>(), new Map([['body-owner', 'hammerspoon'], ['launcher-owner', 'Raycast']])])
      expect(await check(world({ files }).deps)).toHaveLength(2)
  })
})

describe('retiring Hammerspoon', () => {
  it('writes the marker, turns off the launch at login, and quits', async () => {
    const w = world()
    expect(await off(w.deps)).toBe(true)
    expect(w.state.files.get('hammerspoon-off')).toBe('autoLaunch=true\n')
    expect(w.state.autoLaunch).toBe(false)
    expect(w.state.running).toBe(false)
    // Only the marker is written, and nothing is deleted.
    expect(w.calls.filter(call => call.startsWith('write') || call.startsWith('remove'))).toEqual(['write hammerspoon-off'])
  })

  it('changes nothing when the check fails', async () => {
    const w = world({ moved: [] })
    expect(await off(w.deps)).toBe(false)
    expect(w.changed()).toEqual([])
    expect(w.said.join('\n')).toContain('什么都没改')
  })

  it('changes nothing while Hammerspoon does not run', async () => {
    const w = world({ running: false })
    expect(await off(w.deps)).toBe(false)
    expect(w.changed()).toEqual([])
  })

  it('puts it back when the launch at login stays on', async () => {
    const w = world({ stuckAutoLaunch: true })
    expect(await off(w.deps)).toBe(false)
    expect(w.state.files.has('hammerspoon-off')).toBe(false)
    expect(w.state.autoLaunch).toBe(true)
    expect(w.state.running).toBe(true)
  })

  it('uses the tool in the application when hs is not on the PATH, and killall when it does not quit', async () => {
    const w = world({ noHs: true, stubborn: true })
    expect(await off(w.deps)).toBe(true)
    expect(w.calls).toContain('/usr/bin/killall Hammerspoon')
    expect(w.state.running).toBe(false)
  })

  it('a second time keeps what the first one noted', async () => {
    const w = world()
    await off(w.deps)
    expect(await off(w.deps)).toBe(true)
    // Opened by hand: it is inert, and is quit again. The extension is not asked again.
    w.state.running = true
    w.state.moved = undefined
    expect(await off(w.deps)).toBe(true)
    expect(w.state.files.get('hammerspoon-off')).toBe('autoLaunch=true\n')
  })
})

describe('the way back', () => {
  it('deletes the marker, starts it, and turns the launch at login on again, without the extension', async () => {
    const w = world()
    await off(w.deps)
    w.state.moved = undefined
    expect(await on(w.deps)).toBe(true)
    expect(w.state.files.has('hammerspoon-off')).toBe(false)
    expect(w.state.running).toBe(true)
    expect(w.state.autoLaunch).toBe(true)
    expect(w.calls).toContain('/usr/bin/open -g -a Hammerspoon')
  })

  it('reloads an inert one that runs', async () => {
    const w = world({ files: new Map([['hammerspoon-off', 'autoLaunch=true\n']]), autoLaunch: false })
    expect(await on(w.deps)).toBe(true)
    expect(w.calls.some(call => call.includes('hs.reload'))).toBe(true)
    expect(w.calls).not.toContain('/usr/bin/open -g -a Hammerspoon')
    expect(w.state.autoLaunch).toBe(true)
  })

  it('leaves the launch at login off when it was off before', async () => {
    const w = world({ autoLaunch: false })
    await off(w.deps)
    expect(await on(w.deps)).toBe(true)
    expect(w.state.autoLaunch).toBe(false)
  })

  it('does nothing when it was not retired', async () => {
    const w = world()
    expect(await on(w.deps)).toBe(true)
    expect(w.calls).toEqual([])
  })
})

describe('how a program is run', () => {
  /** As `hs` with a pipe: it reads its input to the end first, and answers only then. */
  const READS_FIRST = 'let n = 0; process.stdin.on("data", c => n += c.length); process.stdin.on("end", () => process.stdout.write(`read ${n}`))'

  // Long limits: without the closing it would hang until the program is killed, on a slow machine too.
  it('closes its input, so a program that reads it first still answers', { timeout: 30_000 }, async () => {
    expect(await runProgram(process.execPath, ['-e', READS_FIRST], 20_000)).toEqual({ code: 0, stdout: 'read 0' })
  })
})

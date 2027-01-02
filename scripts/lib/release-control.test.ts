import type { Socket } from 'node:net'

import type { Machine, QuietPaths } from './release-control'

import { chmod, mkdir, symlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { checkQuiet, partsUp, quitWhenQuiet } from './release-control'
import { lookUpTestRun, readTestRuns, repositorySlug } from './release-host'
import { tempDir, writeText } from './test-support'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0))
    await cleanup()
})

interface World {
  /** `old`: a version before `status`, such as 36f8ed4e. */
  version: 'new' | 'old'
  chat: string
  /** What the new version answers to `status`, beside `ok`. */
  status: Record<string, unknown>
  /** How she stops: the connection of a `status` ends with no answer after this many. */
  answers: number
  /** What the old version says. */
  moved: string[]
  listen: Record<string, unknown>
  desk: Record<string, unknown>
  /** The types of the commands that came. */
  asked: string[]
  /** The names of the processes that `pgrep` finds, as parts of its pattern. */
  processes: string[]
  front: string
  quits: string[]
}

/** A control socket that answers like the extension, and the programs of a Mac. */
async function fixture() {
  const work = await tempDir()
  const paths: QuietPaths = {
    socketPath: join(work, 'natsume.sock'),
    raycastDir: join(work, 'raycast'),
    home: join(work, 'home'),
    appBundle: join(work, 'AIRI.app'),
    userData: join(work, 'user-data'),
  }
  await mkdir(paths.userData, { recursive: true })
  await symlink('example-host-4321', join(paths.userData, 'SingletonLock'))
  const world: World = {
    version: 'new',
    chat: 'idle',
    status: { dictating: false, mic: false, meeting: false, game: false, speaking: false, parts: ['voice', 'listen'] },
    answers: Infinity,
    asked: [],
    moved: ['listen'],
    listen: { busy: false, mic: false, phase: 'idle' },
    desk: { meeting: false, game: false },
    processes: [],
    front: 'clear',
    quits: [],
  }
  const connections = new Set<Socket>()
  const server = createServer((socket) => {
    connections.add(socket)
    socket.on('error', () => {})
    socket.on('data', (data) => {
      const { type } = JSON.parse(data.toString('utf8')) as { type: string }
      const send = (body: Record<string, unknown>) => socket.write(`${JSON.stringify({ v: 1, ...body })}\n`)
      world.asked.push(type)
      if (type === 'airi-state') {
        send({ ok: true, state: world.chat })
      }
      else if (type === 'status' && world.version === 'new') {
        if (world.asked.filter(asked => asked === 'status').length > world.answers)
          socket.destroy()
        else
          send({ ok: true, ...world.status })
      }
      else if (type === 'moved-status' && world.version === 'old') {
        send({ ok: true, moved: world.moved })
      }
      else if (type === 'subscribe' && world.version === 'old') {
        send({ ok: true })
        send({ event: 'listen', ...world.listen })
        send({ event: 'state', ...world.desk })
      }
      else {
        // The words of both versions for a type that they do not know.
        send({ ok: false, reason: 'invalid' })
      }
    })
  })
  await new Promise<void>(resolve => server.listen(paths.socketPath, resolve))
  await chmod(paths.socketPath, 0o600)
  cleanups.push(async () => {
    for (const socket of connections)
      socket.destroy()
    await new Promise(resolve => server.close(resolve))
  })

  let clock = 0
  const machine: Machine = {
    run: async (command, args) => {
      if (command.endsWith('pgrep'))
        return { status: world.processes.some(name => args.at(-1)!.includes(name)) ? 0 : 1, stdout: '' }
      if (command.endsWith('lsof'))
        return { status: 0, stdout: `p4321\nn${paths.socketPath}\n` }
      const script = args.at(-1)!
      if (script.includes('a.terminate')) {
        world.quits.push(script)
        return { status: 0, stdout: 'requested\n' }
      }
      return { status: 0, stdout: `${world.front}\n` }
    },
    // The clock moves by the asked time, and a short real wait lets the socket deliver.
    sleep: async (ms) => {
      clock += ms
      await new Promise(resolve => setTimeout(resolve, 2))
    },
    now: () => clock,
    isPidAlive: () => true,
    uid: process.getuid!(),
  }
  return { paths, world, machine }
}

describe('whether now is a time to restart AIRI', () => {
  it.each(['new', 'old'] as const)('asks the AIRI of this profile to quit after a quiet while (%s version)', async (version) => {
    const f = await fixture()
    f.world.version = version
    await quitWhenQuiet(f.machine, f.paths)
    expect(f.world.quits).toHaveLength(1)
    expect(f.world.quits[0]).toContain('runningApplicationWithProcessIdentifier(4321)')
    expect(f.machine.now()).toBeGreaterThanOrEqual(22_500)
    // Only a version that does not know `status` is subscribed to.
    expect(f.world.asked.includes('subscribe')).toBe(version === 'old')
    expect(f.world.asked.includes('moved-status')).toBe(version === 'old')
  })

  it.each<[string, Partial<World>]>([
    ['the chat answers', { chat: 'answering' }],
    ['osu! runs', { processes: ['osu!?'] }],
    ['she speaks', { processes: ['natsume-play'] }],
    ['a meeting app is in front', { front: 'hold' }],
  ])('does not ask when %s', async (_name, change) => {
    for (const version of ['new', 'old'] as const) {
      const f = await fixture()
      Object.assign(f.world, change, { version })
      await expect(quitWhenQuiet(f.machine, f.paths)).rejects.toThrow('现在不换')
      expect(f.world.quits).toEqual([])
    }
  })

  it.each([
    ['the microphone is in use', { mic: true }],
    ['a dictation runs', { dictating: true }],
    ['there is a meeting', { meeting: true }],
    ['there is a game', { game: true }],
    ['she speaks', { speaking: true }],
    ['listening does not run', { mic: undefined, dictating: undefined }],
    ['nothing watches for a meeting', { meeting: undefined }],
  ])('does not ask the new version when %s', async (_name, change) => {
    const f = await fixture()
    Object.assign(f.world.status, change)
    await expect(quitWhenQuiet(f.machine, f.paths)).rejects.toThrow('现在不换')
    expect(f.world.quits).toEqual([])
    expect(f.world.asked).not.toContain('subscribe')
  })

  it.each<[string, Partial<World>]>([
    ['the microphone is in use', { listen: { busy: false, mic: true, phase: 'idle' } }],
    ['a dictation runs', { listen: { busy: true, mic: false, phase: 'heard' } }],
    ['there is a meeting', { desk: { meeting: true, game: false } }],
    ['there is a game', { desk: { meeting: false, game: true } }],
    ['listening is not taken over', { moved: ['voice'] }],
  ])('does not ask the old version when %s', async (_name, change) => {
    const f = await fixture()
    Object.assign(f.world, change, { version: 'old' })
    await expect(quitWhenQuiet(f.machine, f.paths)).rejects.toThrow('现在不换')
    expect(f.world.quits).toEqual([])
  })

  it.each([
    ['at the first question', 0],
    ['while it watches', 2],
    ['at the last look', -1],
  ])('does not ask when she stops just as she is asked (%s), and does not take her for an old version', async (_name, answers) => {
    const f = await fixture()
    if (answers < 0) {
      // Every question but the last one of a quiet run is answered.
      const quiet = await fixture()
      await quitWhenQuiet(quiet.machine, quiet.paths)
      f.world.answers = quiet.world.asked.filter(asked => asked === 'status').length - 1
    }
    else {
      f.world.answers = answers
    }
    await expect(quitWhenQuiet(f.machine, f.paths)).rejects.toThrow('扩展没有回话')
    expect(f.world.quits).toEqual([])
    expect(f.world.asked).not.toContain('subscribe')
    expect(f.world.asked).not.toContain('moved-status')
  })

  it('does not ask an AIRI that the control socket does not belong to', async () => {
    const f = await fixture()
    const run = f.machine.run
    f.machine.run = async (command, args) => command.endsWith('lsof') ? { status: 0, stdout: 'p4321\nn/tmp/other.sock\n' } : run(command, args)
    await expect(quitWhenQuiet(f.machine, f.paths)).rejects.toThrow('控制口不属于这个 AIRI')
    expect(f.world.quits).toEqual([])
  })

  it.each(['new', 'old'] as const)('reads which parts are up from the %s version, and nothing from one that stopped', async (version) => {
    const f = await fixture()
    f.world.version = version
    expect(await partsUp(f.paths.socketPath)).toEqual(version === 'new' ? ['voice', 'listen'] : ['listen'])
    expect(await partsUp(join(f.paths.home, 'gone.sock'))).toBeUndefined()
  })

  it('still looks for a game and the Raycast development mode when AIRI is closed', async () => {
    const f = await fixture()
    await expect(checkQuiet(f.machine, f.paths, false)).resolves.toBeUndefined()
    await writeText(join(f.paths.raycastDir, 'cli.pid'), '999')
    await expect(checkQuiet(f.machine, f.paths, false)).rejects.toThrow('开发模式')
  })
})

describe('the record of the full checks', () => {
  const commit = 'a'.repeat(40)
  const answer = (...runs: Array<[string, string, string]>) => JSON.stringify({
    workflow_runs: runs.map(([head_sha, conclusion, run_started_at]) => ({ head_sha, conclusion, run_started_at, status: 'completed', html_url: 'https://example.com/run' })),
  })

  it('goes by the newest finished run of this commit', () => {
    expect(readTestRuns(answer([commit, 'success', '2030-01-01']), commit)).toEqual({ passed: true, url: 'https://example.com/run' })
    expect(readTestRuns(answer([commit, 'success', '2030-01-01'], [commit, 'failure', '2030-01-02']), commit)).toMatchObject({ passed: false })
    expect(readTestRuns(answer([commit, 'success', '2030-01-01'], [commit, 'cancelled', '2030-01-02']), commit)).toMatchObject({ passed: true })
  })

  it('is not a pass without a run of this commit or with an unreadable answer', () => {
    expect(readTestRuns(answer(['b'.repeat(40), 'success', '2030-01-01']), commit)).toMatchObject({ passed: false })
    expect(readTestRuns('not json', commit)).toMatchObject({ passed: false })
  })

  it.each([
    [4, 'To get started with GitHub CLI, please run:  gh auth login', '先 gh auth login'],
    [1, 'gh: Bad credentials (HTTP 401)', '先 gh auth login'],
    [127, '', '没有 gh'],
    [1, 'error connecting to api.github.com\ncheck your internet connection', '查不到 GitHub：error connecting to api.github.com'],
    [-1, '', '查不到 GitHub：gh 没有回答'],
  ])('says why gh, ending with %i, found nothing', async (status, stderr, reason) => {
    const found = await lookUpTestRun(async () => ({ status, stdout: '', stderr }), 'example/natsume', commit)
    expect(found).toMatchObject({ passed: false, reason: expect.stringContaining(reason) })
  })

  it('asks gh for the runs of this commit', async () => {
    const calls: string[][] = []
    const found = await lookUpTestRun(async (command, args) => {
      calls.push([command, ...args])
      return { status: 0, stdout: answer([commit, 'success', '2030-01-01']), stderr: '' }
    }, 'example/natsume', commit)

    expect(found).toEqual({ passed: true, url: 'https://example.com/run' })
    expect(calls).toEqual([['gh', 'api', `repos/example/natsume/actions/workflows/ci.yml/runs?head_sha=${commit}&per_page=30`]])
  })

  it('reads the repository from the remote', () => {
    expect(repositorySlug('https://github.com/example/natsume.git\n')).toBe('example/natsume')
    expect(repositorySlug('git@github.com:example/natsume')).toBe('example/natsume')
    expect(repositorySlug('/home/user/natsume')).toBeUndefined()
  })
})

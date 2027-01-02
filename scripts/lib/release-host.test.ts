import type { RunningState } from './running'

import { createServer } from 'node:net'
import { join } from 'node:path'
import process from 'node:process'

import { describe, expect, it } from 'vitest'

import { checkEntry, lookUpTestRun, readStatus, readTestRuns, repositorySlug, restartAiri } from './release-host'
import { tempDir, writeText } from './test-support'

/** A control socket that answers each line with the given reply. */
async function answering(reply: string) {
  const path = join(await tempDir(), 'natsume.sock')
  const server = createServer(socket => socket.once('data', () => socket.end(reply)))
  await new Promise<void>(resolve => server.listen(path, resolve))
  return { path, close: () => server.close() }
}

describe('what the installer reads from the control socket', () => {
  it('takes the folder, the parts, and whether she talks or listens', async () => {
    const socket = await answering('{"v":1,"ok":true,"folder":"/home/user/natsume/abc","parts":["voice"],"speaking":true,"dictating":false}\n')
    await expect(readStatus(socket.path)).resolves.toEqual({ folder: '/home/user/natsume/abc', parts: ['voice'], speaking: true, dictating: false })
    socket.close()
  })

  it.each([
    ['a refusal', '{"v":1,"ok":false,"reason":"invalid"}\n'],
    ['a line that is not JSON', 'no\n'],
    ['no line', ''],
  ])('has no answer for %s', async (_name, reply) => {
    const socket = await answering(reply)
    await expect(readStatus(socket.path)).resolves.toBeUndefined()
    socket.close()
  })

  it('has no answer without a socket', async () => {
    await expect(readStatus(join(await tempDir(), 'none.sock'))).resolves.toBeUndefined()
  })
})

describe('the import of a new version before it is taken', () => {
  const entry = async (text: string): Promise<string> => {
    const path = join(await tempDir(), 'main.mjs')
    await writeText(path, text)
    return path
  }

  it('takes an entry that the extension host can load', async () => {
    await expect(checkEntry(process.execPath, await entry('export default { id: \'natsume\', setup() {} }\n'))).resolves.toBeUndefined()
  })

  it.each([
    ['throws while it is imported', 'throw new Error(\'broken on purpose\')\n', 'broken on purpose'],
    ['has a syntax error', 'export default {', '导入不了'],
    ['has no setup', 'export default { id: \'natsume\' }\n', '导入不了'],
    ['has another id', 'export default { id: \'other\', setup() {} }\n', '导入不了'],
  ])('refuses an entry that %s', async (_name, text, reason) => {
    await expect(checkEntry(process.execPath, await entry(text))).rejects.toThrow(reason)
  })

  it('refuses when the program does not run the script', async () => {
    await expect(checkEntry('/bin/true', await entry('export default {}\n'))).rejects.toThrow('导入不了')
  })
})

describe('restarting AIRI', () => {
  const steps = (states: Array<RunningState['state']>) => {
    const events: string[] = []
    return {
      events,
      quit: async () => { events.push('quit') },
      open: async () => { events.push('open') },
      probe: async () => ({ state: states.length > 1 ? states.shift()! : states[0]! } as RunningState),
      sleep: async () => { events.push('wait') },
    }
  }

  it('opens it only after it is closed', async () => {
    const given = steps(['running', 'running', 'closed'])
    await restartAiri(given)
    expect(given.events).toEqual(['quit', 'wait', 'wait', 'open'])
  })

  it('does not open it again while it does not quit', async () => {
    const given = steps(['running'])
    await expect(restartAiri(given)).rejects.toThrow('还开着')
    expect(given.events).not.toContain('open')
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

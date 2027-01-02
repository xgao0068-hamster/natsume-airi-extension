import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createOrcaExec } from '../watch/orca-exec'
import { callOrca, latestNote, listArgs, MAX_TARGETS, parseTargets, readPage, readReply, showArgs } from './orca'

describe('the setting', () => {
  it('takes several bots, with and without a server', () => {
    expect(parseTargets(' a@server one, b \n c@two，d、e@three；f ')).toEqual([
      { bot: 'a', server: 'server one' },
      { bot: 'b' },
      { bot: 'c', server: 'two' },
      { bot: 'd' },
      { bot: 'e', server: 'three' },
      { bot: 'f' },
    ])
  })

  it('leaves out what is empty, twice, a flag, or has a control character', () => {
    expect(parseTargets('')).toEqual([])
    expect(parseTargets(' , ,@server')).toEqual([])
    expect(parseTargets('a, a, -x, a@-y, b\u0007c')).toEqual([{ bot: 'a' }])
    expect(parseTargets(Array.from({ length: 20 }, (_, i) => `bot-${i}`).join(','))).toHaveLength(MAX_TARGETS)
  })
})

describe('the arguments', () => {
  it('keeps each name as one entry', () => {
    const odd = { bot: 'a "b" $(c); d', server: 'e f|g' }
    expect(listArgs(odd)).toEqual(['bot', 'item', 'list', '--environment', 'e f|g', '--bot', 'a "b" $(c); d', '--all', '--limit', '100', '--json'])
    expect(listArgs({ bot: 'a' }, { statuses: ['needs_you', 'done'], cursor: 'next', limit: 1 }))
      .toEqual(['bot', 'item', 'list', '--bot', 'a', '--status', 'needs_you,done', '--limit', '1', '--cursor', 'next', '--json'])
    expect(showArgs({ bot: 'a', server: 's' }, 'uid-1')).toEqual(['bot', 'item', 'show', 'uid-1', '--environment', 's', '--json'])
  })
})

describe('the answers', () => {
  const error = (value: object) => readReply({ code: 1, timedOut: false, stdout: JSON.stringify({ ok: false, error: value }) })

  it('names the kind of a failure', () => {
    expect(error({ code: 'invalid_argument', message: 'No bot named x' })).toEqual({ ok: false, why: 'no-bot' })
    expect(error({ code: 'invalid_argument', message: 'Unknown Orca server', data: { knownEnvironments: [] } })).toEqual({ ok: false, why: 'not-paired' })
    expect(error({ code: 'invalid_argument', message: 'Unknown flag', data: { validFlags: [] } })).toEqual({ ok: false, why: 'bad-reply' })
    expect(error({ code: 'remote_runtime_unavailable', message: 'x' })).toEqual({ ok: false, why: 'unreachable' })
    expect(error({ code: 'runtime_timeout', message: 'x' })).toEqual({ ok: false, why: 'timeout' })
    expect(readReply({ code: 0, timedOut: false, stdout: 'not json' })).toEqual({ ok: false, why: 'bad-reply' })
    expect(readReply({ code: null, timedOut: true, stdout: '' })).toEqual({ ok: false, why: 'timeout' })
    expect(readReply({ code: 2, timedOut: false, stdout: '{"ok":true,"result":{}}' })).toEqual({ ok: false, why: 'bad-reply' })
  })

  it('reads the fields of an item, and skips a broken one', () => {
    const page = readPage({
      items: [
        { uid: 'u', title: 't', status: 'needs_you', updatedAt: 5, number: 3, question: { gist: 'g', decisions: [{ question: 'q?', replies: [{ label: 'yes', recommended: true }, { label: 'no' }] }] } },
        { uid: 'v', status: 'something new', lastActivityAt: 4 },
        { title: 'no id' },
        7,
      ],
      nextCursor: 'n',
    })
    expect(page).toEqual({
      items: [
        { uid: 'u', title: 't', status: 'needs_you', changedAt: 5, number: 3, context: 'g', questions: [{ question: 'q?', options: [{ label: 'yes', recommended: true }, { label: 'no', recommended: false }] }] },
        { uid: 'v', title: '', status: 'other', changedAt: 4, questions: [] },
      ],
      next: 'n',
    })
  })

  it('takes the newest note of the events', () => {
    expect(latestNote({ events: [
      { at: 2, data: { text: 'second' } },
      { at: 1, data: { text: 'first' } },
      { at: 3, data: { status: 'waiting' } },
    ] })).toBe('second')
    expect(latestNote({ events: [{ at: 1, data: { ask: { context: 'why I ask' } } }] })).toBe('why I ask')
    expect(latestNote({})).toBeUndefined()
  })
})

describe.skipIf(process.platform === 'win32')('the program', () => {
  let folder = ''
  const script = async (name: string, body: string): Promise<string> => {
    const file = join(folder, name)
    await writeFile(file, `#!/bin/sh\n${body}\n`)
    await chmod(file, 0o700)
    return file
  }
  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'natsume-orca-'))
  })
  afterAll(async () => {
    await rm(folder, { recursive: true, force: true })
  })

  it('gets each argument unchanged, and no shell reads it', async () => {
    // It answers with its arguments, one line each, inside a JSON text.
    const file = await script('echo', `exec "${process.execPath}" -e 'process.stdout.write(JSON.stringify({ ok: true, result: process.argv.slice(1) }))' -- "$@"`)
    const args = ['a b', '"quoted"', '$(touch nothing)', 'x;y']
    await expect(callOrca(createOrcaExec().exec, [file], args)).resolves.toEqual({ ok: true, result: args })
  })

  it('takes the next place when there is no program at the first', async () => {
    const file = await script('second', `echo '{"ok":true,"result":1}'`)
    await expect(callOrca(createOrcaExec().exec, [join(folder, 'missing'), file], [])).resolves.toEqual({ ok: true, result: 1 })
    await expect(callOrca(createOrcaExec().exec, [join(folder, 'missing')], [])).resolves.toEqual({ ok: false, why: 'no-command' })
  })

  it('reads the error of a program that ends with 1', async () => {
    const file = await script('fails', `echo '{"ok":false,"error":{"code":"remote_runtime_unavailable"}}'; exit 1`)
    await expect(callOrca(createOrcaExec().exec, [file], [])).resolves.toEqual({ ok: false, why: 'unreachable' })
  })

  it('ends a program that takes too long', async () => {
    const file = await script('slow', 'exec sleep 30')
    const run = await createOrcaExec().exec(file, [], { timeoutMs: 200, maxBytes: 100 })
    expect(run).toMatchObject({ code: null, timedOut: true })
  })
})

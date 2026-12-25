/**
 * The sync with real git: a bare repository in a temporary folder and checkouts of it that stand for Macs.
 * The names and addresses are made up, and no git configuration of this machine is read.
 */
import type { Git } from './git'

import { execFile } from 'node:child_process'
import { chmod, cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

import { afterAll, afterEach, describe, expect, it } from 'vitest'

import { PrefsCheckout } from './checkout'
import { createGit, gitEnvironment } from './git'

const run = promisify(execFile)

const cleanups: string[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map(folder => rm(folder, { recursive: true, force: true })))
})

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

const SEED: Record<string, string> = {
  'settings.json': json({ 'description': 'example', 'desktop.sitMinutes': 60 }),
  'voice-vocabulary.json': json({ apps: { 'Example Editor': ['editor'] }, words: ['one'] }),
  'context-menu.json': json({ inner: ['a'] }),
  'persona.md': 'persona one\n',
}

/** Each case starts many processes of git, which takes long while the whole suite runs. */
const SLOW = { timeout: 60_000 }

const environment = (home: string): Record<string, string> => ({
  PATH: process.env.PATH ?? '',
  HOME: home,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Example',
  GIT_AUTHOR_EMAIL: 'user@example.com',
  GIT_COMMITTER_NAME: 'Example',
  GIT_COMMITTER_EMAIL: 'user@example.com',
})

const gitIn = (env: Record<string, string>) => async (folder: string, ...args: string[]): Promise<string> => (await run('git', args, { cwd: folder, env })).stdout

/** A bare repository with a seed and one checkout of it. Each seed is made once, and a case works on copies. */
const templates = new Map<string, Promise<string>>()
afterAll(async () => {
  for (const made of templates.values())
    await rm(await made, { recursive: true, force: true })
})

function template(seed: Record<string, string>): Promise<string> {
  const key = JSON.stringify(seed)
  let made = templates.get(key)
  if (!made) {
    made = (async () => {
      const root = await mkdtemp(join(tmpdir(), 'natsume-sync-template-'))
      const git = gitIn(environment(root))
      const [remote, start] = [join(root, 'remote.git'), join(root, 'seed')]
      await git(root, 'init', '-q', '--bare', '-b', 'prefs', remote)
      await git(root, 'init', '-q', '-b', 'prefs', start)
      for (const [name, text] of Object.entries(seed))
        await writeFile(join(start, name), text)
      await git(start, 'add', '--', ...Object.keys(seed))
      await git(start, 'commit', '-q', '-m', 'example')
      await git(start, 'push', '-q', remote, 'prefs')
      await git(root, 'clone', '-q', '-b', 'prefs', remote, join(root, 'clone'))
      return root
    })()
    templates.set(key, made)
  }
  return made
}

async function world(seed: Record<string, string> = SEED) {
  const made = await template(seed)
  const root = await mkdtemp(join(tmpdir(), 'natsume-sync-spec-'))
  cleanups.push(root)
  const env = environment(root)
  const git = gitIn(env)
  const remote = join(root, 'remote.git')
  await cp(join(made, 'remote.git'), remote, { recursive: true })

  const write = async (folder: string, name: string, text: string): Promise<void> => writeFile(join(folder, name), text)
  const commit = async (folder: string, files: Record<string, string>): Promise<void> => {
    for (const [name, text] of Object.entries(files))
      await write(folder, name, text)
    await git(folder, 'add', '--', ...Object.keys(files))
    await git(folder, 'commit', '-q', '-m', 'example')
  }

  /** A checkout as the seed was, not as the remote is now. */
  const mac = async (name: string, intercept: (git: Git) => Git = inner => inner) => {
    const folder = join(root, name)
    await cp(join(made, 'clone'), folder, { recursive: true })
    // The copy still names the remote of the template.
    const config = join(folder, '.git', 'config')
    const pointed = (await readFile(config, 'utf8')).replace(/^(\s*url = ).*$/m, `$1${remote}`)
    if (!pointed.includes(`url = ${remote}`))
      throw new Error('the copied checkout does not name the remote of this case')
    await writeFile(config, pointed)
    const checkout = new PrefsCheckout(folder, intercept(createGit(folder, env)), job => job(), () => 1000)
    return {
      folder,
      checkout,
      sync: () => checkout.sync(),
      read: (file: string) => readFile(join(folder, file), 'utf8'),
      value: async (file: string) => JSON.parse(await readFile(join(folder, file), 'utf8')) as Record<string, unknown>,
      write: (file: string, value: unknown) => write(folder, file, typeof value === 'string' ? value : json(value)),
      commit: (files: Record<string, string>) => commit(folder, files),
      git: (...args: string[]) => git(folder, ...args),
      conflicts: async () => (await checkout.view()).conflicts,
    }
  }

  /** The value of a file on the branch of the remote. */
  const pushed = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await git(remote, 'show', `prefs:${file}`)) as Record<string, unknown>
  return { root, remote, env, git, mac, pushed }
}

const OK = { state: 'ok' }

describe('the sync of two Macs', SLOW, () => {
  it('takes the changes of different items from both', async () => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 90 })
    await b.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 60, 'desktop.tea': false })
    await b.write('voice-vocabulary.json', { apps: { 'Example Editor': ['editor'], 'Example Notes': ['notes'] }, words: ['one'] })
    expect(await a.sync()).toMatchObject(OK)
    expect(await b.sync()).toEqual({ state: 'ok', changed: ['settings.json'] })
    expect(await a.sync()).toMatchObject(OK)
    for (const side of [a, b]) {
      expect(await side.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': false })
      expect((await side.value('voice-vocabulary.json')).apps).toHaveProperty('Example Notes')
      expect(await side.git('status', '--porcelain')).toBe('')
    }
    expect((await a.checkout.view()).lastOk).toBe(1000)
  })

  it('does nothing when nothing changed', async () => {
    const w = await world()
    const a = await w.mac('a')
    const before = await w.git(w.remote, 'rev-parse', 'prefs')
    expect(await a.sync()).toEqual({ state: 'ok', changed: [] })
    expect(await w.git(w.remote, 'rev-parse', 'prefs')).toBe(before)
  })

  async function conflicting() {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 90, 'desktop.meal': false })
    await b.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 45, 'desktop.tea': false })
    await a.sync()
    await b.sync()
    return { w, a, b }
  }

  it('holds an item that both changed, and syncs the others', async () => {
    const { w, a, b } = await conflicting()
    expect(await b.conflicts()).toMatchObject([{ file: 'settings.json', path: ['desktop.sitMinutes'], mine: 45, theirs: 90 }])
    // Each uses its own value. The branch keeps the one that was pushed first.
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 45, 'desktop.meal': false, 'desktop.tea': false })
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': false })
    await a.sync()
    expect(await a.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': false })
    expect(await a.conflicts()).toEqual([])

    // Another item of the same file still goes out, without the held one.
    await b.write('settings.json', { ...await b.value('settings.json'), 'desktop.net': false })
    await b.sync()
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.net': false })
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 45 })
    expect(await b.conflicts()).toHaveLength(1)
  })

  it('gives the value of this Mac to the others when you keep it', async () => {
    const { w, a, b } = await conflicting()
    const [held] = await b.conflicts()
    expect(await b.checkout.choose(held!.id, 'mine')).toBe(true)
    await b.sync()
    await a.sync()
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 45 })
    expect(await a.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 45 })
    expect(await b.conflicts()).toEqual([])
    expect(await b.git('status', '--porcelain')).toBe('')
  })

  it('writes the value of the other Mac when you take it', async () => {
    const { b } = await conflicting()
    const [held] = await b.conflicts()
    expect(await b.checkout.choose(held!.id, 'theirs')).toBe(true)
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': false })
    expect(await b.conflicts()).toEqual([])
    expect(await b.git('status', '--porcelain')).toBe('')
  })

  it('shows the newest value of the other side, refuses a choice for an old one, and ends a hold of equal values', async () => {
    const { a, b } = await conflicting()
    const [old] = await b.conflicts()
    await a.write('settings.json', { ...await a.value('settings.json'), 'desktop.sitMinutes': 120 })
    await a.sync()
    await b.sync()
    expect(await b.conflicts()).toMatchObject([{ mine: 45, theirs: 120 }])
    expect(await b.checkout.choose(old!.id, 'theirs')).toBe(false)
    await b.write('settings.json', { ...await b.value('settings.json'), 'desktop.sitMinutes': 120 })
    await b.sync()
    expect(await b.conflicts()).toEqual([])
    expect(await b.git('status', '--porcelain')).toBe('')
  })

  it('takes a Mac that is commits behind and has a change that is not committed', async () => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 90 })
    await a.sync()
    await a.write('voice-vocabulary.json', { apps: { 'Example Editor': ['editor'] }, words: ['one', 'two'] })
    await a.sync()
    await b.write('voice-vocabulary.json', { apps: { 'Example Editor': ['editor', 'code'] }, words: ['one'] })
    expect((await b.git('rev-list', '--count', 'HEAD')).trim()).toBe('1')
    expect(await b.sync()).toMatchObject(OK)
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90 })
    expect(await b.value('voice-vocabulary.json')).toEqual({ apps: { 'Example Editor': ['editor', 'code'] }, words: ['one', 'two'] })
    expect(await w.pushed('voice-vocabulary.json')).toEqual({ apps: { 'Example Editor': ['editor', 'code'] }, words: ['one', 'two'] })
    expect(await b.git('status', '--porcelain')).toBe('')
  })

  it('commits only the synced files, and follows the others', async () => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.commit({ 'persona.md': 'persona two\n' })
    await a.git('push', '-q')
    await b.write('notes.txt', 'only here\n')
    await b.write('settings.json', { 'desktop.tea': false })
    expect(await b.sync()).toMatchObject(OK)
    expect(await b.read('persona.md')).toBe('persona two\n')
    expect((await b.git('status', '--porcelain')).trim()).toBe('?? notes.txt')
    expect(await w.git(w.remote, 'ls-tree', '--name-only', 'prefs')).not.toContain('notes.txt')
  })

  it('stops before it overwrites a change of another file', async () => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.commit({ 'persona.md': 'persona two\n' })
    await a.git('push', '-q')
    await b.write('persona.md', 'persona of this Mac\n')
    const head = await b.git('rev-parse', 'HEAD')
    expect(await b.sync()).toEqual({ state: 'stopped', why: 'local-changes' })
    expect(await b.read('persona.md')).toBe('persona of this Mac\n')
    expect(await b.git('rev-parse', 'HEAD')).toBe(head)
  })

  it('merges another file that both committed to, and stops when its lines do not merge', async () => {
    const w = await world({ ...SEED, 'rules.md': 'one\n\n\n\ntwo\n' })
    const [a, b, c] = [await w.mac('a'), await w.mac('b'), await w.mac('c')]
    await a.commit({ 'rules.md': 'ONE\n\n\n\ntwo\n' })
    await a.git('push', '-q')
    await b.commit({ 'rules.md': 'one\n\n\n\nTWO\n' })
    expect(await b.sync()).toMatchObject(OK)
    expect(await b.read('rules.md')).toBe('ONE\n\n\n\nTWO\n')
    await c.commit({ 'rules.md': 'mine\n\n\n\ntwo\n' })
    expect(await c.sync()).toEqual({ state: 'stopped', why: 'manual', file: 'rules.md' })
    expect(await c.read('rules.md')).toBe('mine\n\n\n\ntwo\n')
    expect(await c.git('status', '--porcelain')).toBe('')
  })

  it('copies a file with its old name to the new one, and merges two such copies against it', async () => {
    const old = '语音词表.json' // rename:keep-legacy
    const w = await world({ [old]: json({ a: 1, b: 1 }) })
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.write('voice-vocabulary.json', { a: 2, b: 1 })
    await a.sync()
    // This one still has only the old name, with a change of its own.
    await b.write(old, { a: 1, b: 2 })
    await b.write('voice-vocabulary.json', { a: 1, b: 2 })
    expect(await b.sync()).toMatchObject(OK)
    expect(await b.value('voice-vocabulary.json')).toEqual({ a: 2, b: 2 })
    expect(await w.pushed('voice-vocabulary.json')).toEqual({ a: 2, b: 2 })
    expect(await w.pushed(old)).toEqual({ a: 1, b: 2 })
  })

  it('syncs the private vocabulary that one Mac makes', async () => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.write('private-vocab.json', { words: ['private'] })
    await a.sync()
    expect(await b.sync()).toEqual({ state: 'ok', changed: ['private-vocab.json'] })
    expect(await b.value('private-vocab.json')).toEqual({ words: ['private'] })
  })

  it('does not carry the removal of a file', async () => {
    const w = await world()
    const a = await w.mac('a')
    await rm(join(a.folder, 'context-menu.json'))
    expect(await a.sync()).toMatchObject(OK)
    expect(await w.pushed('context-menu.json')).toEqual({ inner: ['a'] })
  })

  it('tries again without the network, and keeps the commit', async () => {
    const w = await world()
    const a = await w.mac('a')
    await rename(w.remote, `${w.remote}.away`)
    await a.write('settings.json', { 'desktop.tea': false })
    expect(await a.sync()).toEqual({ state: 'offline', why: 'network' })
    expect(await a.git('status', '--porcelain')).toBe('')
    expect((await a.checkout.view()).lastOk).toBeUndefined()
    await rename(`${w.remote}.away`, w.remote)
    expect(await a.sync()).toMatchObject(OK)
    expect(await w.pushed('settings.json')).toEqual({ 'desktop.tea': false })
  })

  it('fetches again when the other side moved before the push', async () => {
    const w = await world()
    const b = await w.mac('b')
    let raced = false
    const a = await w.mac('a', inner => async (args, options) => {
      if (args[0] === 'push' && !raced) {
        raced = true
        await b.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 60, 'desktop.tea': false })
        await b.sync()
      }
      return inner(args, options)
    })
    await a.write('voice-vocabulary.json', { words: ['one', 'two'] })
    expect(await a.sync()).toMatchObject(OK)
    expect(await w.pushed('voice-vocabulary.json')).toEqual({ words: ['one', 'two'] })
    expect(await a.value('settings.json')).toMatchObject({ 'desktop.tea': false })
  })

  it('gives up after a second refusal, without force', async () => {
    const w = await world()
    const a = await w.mac('a')
    const hook = join(w.remote, 'hooks', 'pre-receive')
    await mkdir(join(w.remote, 'hooks'), { recursive: true })
    await writeFile(hook, '#!/bin/sh\nexit 1\n')
    await chmod(hook, 0o755)
    const before = await w.git(w.remote, 'rev-parse', 'prefs')
    await a.write('settings.json', { 'desktop.tea': false })
    expect(await a.sync()).toEqual({ state: 'offline', why: 'rejected' })
    expect(await w.git(w.remote, 'rev-parse', 'prefs')).toBe(before)
  })

  it('does the run again when it was broken off before the branch moved', async () => {
    const w = await world()
    const a = await w.mac('a')
    let fail = false
    const b = await w.mac('b', inner => async (args, options) => {
      // The second move of the branch is the one of the merge. The first one is the commit of this Mac.
      if (args[0] === 'update-ref' && fail && args[3] !== undefined && (await inner(['rev-list', '--count', args[2]!])).stdout.trim() !== '2') {
        fail = false
        return { code: 1, stdout: '', stderr: '', timedOut: false }
      }
      return inner(args, options)
    })
    await a.commit({ 'persona.md': 'persona two\n' })
    await a.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 90 })
    await a.sync()
    await b.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 45 })
    fail = true
    expect(await b.sync()).toEqual({ state: 'stopped', why: 'git' })
    expect(await b.sync()).toMatchObject(OK)
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 45 })
    expect(await b.conflicts()).toMatchObject([{ mine: 45, theirs: 90 }])
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90 })
    expect((await b.git('status', '--porcelain')).trim()).toBe('M settings.json')
  })
})

describe('a checkout that is not synced or not in order', SLOW, () => {
  it('is off without a checkout, on another branch, and without an upstream', async () => {
    const w = await world()
    const plain = join(w.root, 'plain')
    await mkdir(plain)
    expect(await new PrefsCheckout(plain, createGit(plain, w.env)).sync()).toEqual({ state: 'off', why: 'no-checkout' })
    // A folder inside another checkout is not the checkout of the preferences.
    const a = await w.mac('a')
    const inside = join(a.folder, 'inside')
    await mkdir(inside)
    expect(await new PrefsCheckout(inside, createGit(inside, w.env)).sync()).toEqual({ state: 'off', why: 'no-checkout' })
    await a.git('checkout', '-q', '-b', 'other')
    expect(await a.sync()).toEqual({ state: 'off', why: 'branch' })
    await a.git('checkout', '-q', 'prefs')
    await a.git('branch', '--unset-upstream')
    expect(await a.sync()).toEqual({ state: 'off', why: 'upstream' })
  })

  it.each([
    ['MERGE_HEAD', 'merging'],
    ['rebase-merge', 'rebasing'],
    ['CHERRY_PICK_HEAD', 'unknown-state'],
    ['index.lock', 'busy'],
  ])('stops and changes nothing with %s', async (mark, why) => {
    const w = await world()
    const a = await w.mac('a')
    await a.write('settings.json', { 'desktop.tea': false })
    const head = await a.git('rev-parse', 'HEAD')
    await writeFile(join(a.folder, '.git', mark), mark === 'MERGE_HEAD' || mark === 'CHERRY_PICK_HEAD' ? head : '')
    expect(await a.sync()).toEqual({ state: 'stopped', why })
    expect(await a.value('settings.json')).toEqual({ 'desktop.tea': false })
    expect(await a.git('rev-parse', 'HEAD')).toBe(head)
  })

  it('does not commit a file that is broken', async () => {
    const w = await world()
    const a = await w.mac('a')
    await a.write('settings.json', '{"desktop.tea": ')
    expect(await a.sync()).toEqual({ state: 'stopped', why: 'broken-file', file: 'settings.json' })
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 60 })
    expect(await a.read('settings.json')).toBe('{"desktop.tea": ')
  })

  it('does not take a broken file from the other side', async () => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    await a.commit({ 'context-menu.json': '{"inner": ' })
    await a.git('push', '-q')
    expect(await b.sync()).toEqual({ state: 'stopped', why: 'broken-remote', file: 'context-menu.json' })
    expect(await b.value('context-menu.json')).toEqual({ inner: ['a'] })
  })

  it('stops when what it holds cannot be read', async () => {
    const w = await world()
    const a = await w.mac('a')
    await writeFile(join(a.folder, '.git', 'natsume-sync.json'), 'not JSON')
    expect(await a.sync()).toEqual({ state: 'stopped', why: 'state-file' })
  })

  it('asks for no password', () => {
    expect(gitEnvironment({ PATH: '/usr/bin', GIT_DIR: '/home/user/elsewhere' })).toMatchObject({
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: '',
      SSH_ASKPASS: '',
      GCM_INTERACTIVE: 'never',
    })
    expect(gitEnvironment({ GIT_DIR: '/home/user/elsewhere' })).not.toHaveProperty('GIT_DIR')
  })

  it('runs ssh in batch mode', async () => {
    const w = await world()
    const seen: string[] = []
    const a = await w.mac('a', inner => (args, options) => {
      if (args[0] === 'fetch' || args[0] === 'push')
        seen.push(options?.env?.GIT_SSH_COMMAND ?? '')
      return inner(args, options)
    })
    await a.sync()
    expect(seen.length).toBeGreaterThan(0)
    for (const command of seen)
      expect(command).toContain('-o BatchMode=yes')
  })
})

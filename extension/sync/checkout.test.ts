/**
 * The sync with real git: a bare repository in a temporary folder and checkouts of it that stand for Macs, each
 * with a data folder of the extension.
 * The names and addresses are made up, and no git configuration of this machine is read.
 */
import type { Exclusive } from './checkout'
import type { Git } from './git'

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

import { afterAll, afterEach, describe, expect, it } from 'vitest'

import { changeSettings } from '../settings/store'
import { LEGACY_NAMES } from './merge'
import { conflictRows } from './schedule'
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
  const mac = async (name: string, intercept: (git: Git) => Git = inner => inner, exclusive?: Exclusive) => {
    const folder = join(root, name)
    await cp(join(made, 'clone'), folder, { recursive: true })
    // The copy still names the remote of the template.
    const config = join(folder, '.git', 'config')
    const pointed = (await readFile(config, 'utf8')).replace(/^(\s*url = ).*$/m, `$1${remote}`)
    if (!pointed.includes(`url = ${remote}`))
      throw new Error('the copied checkout does not name the remote of this case')
    await writeFile(config, pointed)
    const data = join(root, `${name}-data`)
    const checkout = new PrefsCheckout(folder, data, intercept(createGit(folder, env)), exclusive, () => 1000)
    return {
      folder,
      data,
      checkout,
      /** The file with the base and the held items. */
      state: join(checkout.repository, 'natsume-sync.json'),
      sync: () => checkout.sync(),
      read: (file: string) => readFile(join(folder, file), 'utf8'),
      value: async (file: string) => JSON.parse(await readFile(join(folder, file), 'utf8')) as Record<string, unknown>,
      write: (file: string, value: unknown) => write(folder, file, typeof value === 'string' ? value : json(value)),
      commit: (files: Record<string, string>) => commit(folder, files),
      git: (...args: string[]) => git(folder, ...args),
      conflicts: async () => (await checkout.view()).conflicts,
    }
  }

  /** What another writer puts on the branch of the remote. `undefined` takes a file out. */
  let published = 0
  const publish = async (files: Record<string, string | undefined>): Promise<void> => {
    const folder = join(root, `publish-${published++}`)
    await git(root, 'clone', '-q', remote, folder)
    for (const [name, text] of Object.entries(files)) {
      if (text === undefined)
        await git(folder, 'rm', '-q', '--', name)
      else
        await write(folder, name, text)
    }
    await git(folder, 'add', '-A')
    await git(folder, 'commit', '-q', '-m', 'example')
    await git(folder, 'push', '-q')
  }

  /** The value of a file on the branch of the remote. */
  const pushed = async (file: string): Promise<Record<string, unknown>> => JSON.parse(await git(remote, 'show', `prefs:${file}`)) as Record<string, unknown>
  const tip = async (): Promise<string> => (await git(remote, 'rev-parse', 'prefs')).trim()
  return { root, remote, env, git, mac, publish, pushed, tip }
}

/** Every file of the git folder of a checkout: HEAD, the index, the refs and the marks of an operation. */
async function gitState(folder: string): Promise<Record<string, string>> {
  const entries = await readdir(join(folder, '.git'), { recursive: true, withFileTypes: true })
  const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name)).sort()
  return Object.fromEntries(await Promise.all(files.map(async path =>
    [path, createHash('sha256').update(await readFile(path)).digest('hex')] as const)))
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
      for (const file of ['settings.json', 'voice-vocabulary.json'])
        expect(await side.value(file)).toEqual(await w.pushed(file))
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

  it.each(['mine', 'theirs'] as const)('keeps the full %s vocabulary entry selected from the preview', SLOW, async (choice) => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    const file = 'voice-vocabulary.json'
    const value = (end: string) => ({ apps: { 'Example Editor': ['共'.repeat(80) + end] }, words: ['one'] })
    await a.write(file, value('乙'))
    await b.write(file, value('甲'))
    await a.sync()
    await b.sync()
    const [row] = conflictRows(await b.conflicts())
    expect(row!.mine).not.toBe(row!.theirs)
    expect(await b.checkout.choose(row!.id, choice)).toBe(true)
    await b.sync()
    const expected = value(choice === 'mine' ? '甲' : '乙')
    expect(await b.value(file)).toEqual(expected)
    expect(await w.pushed(file)).toEqual(expected)
    expect(await b.conflicts()).toEqual([])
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
    expect(await b.value('settings.json')).toEqual(await w.pushed('settings.json'))
  })

  it('writes the value of the other Mac when you take it', async () => {
    const { w, b } = await conflicting()
    const [held] = await b.conflicts()
    expect(await b.checkout.choose(held!.id, 'theirs')).toBe(true)
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': false })
    expect(await b.conflicts()).toEqual([])
    const head = await w.tip()
    expect(await b.sync()).toEqual({ state: 'ok', changed: [] })
    expect(await w.tip()).toBe(head)
  })

  it('shows the newest value of the other side, refuses a choice for an old one, and ends a hold of equal values', async () => {
    const { w, a, b } = await conflicting()
    const [old] = await b.conflicts()
    await a.write('settings.json', { ...await a.value('settings.json'), 'desktop.sitMinutes': 120 })
    await a.sync()
    await b.sync()
    expect(await b.conflicts()).toMatchObject([{ mine: 45, theirs: 120 }])
    expect(await b.checkout.choose(old!.id, 'theirs')).toBe(false)
    await b.write('settings.json', { ...await b.value('settings.json'), 'desktop.sitMinutes': 120 })
    await b.sync()
    expect(await b.conflicts()).toEqual([])
    expect(await b.value('settings.json')).toEqual(await w.pushed('settings.json'))
  })

  it.each(['mine', 'theirs'] as const)('rejects %s after a local edit without another sync', async (choice) => {
    const { b } = await conflicting()
    const [old] = await b.conflicts()
    const edited = { ...await b.value('settings.json'), 'desktop.sitMinutes': 60 }
    await b.write('settings.json', edited)
    expect(await b.checkout.choose(old!.id, choice)).toBe(false)
    expect(await b.value('settings.json')).toEqual(edited)
    const refreshed = await b.conflicts()
    expect(refreshed).toMatchObject([{ mine: 60, theirs: 90 }])
    expect(refreshed[0]!.id).not.toBe(old!.id)
  })

  it('accepts a choice after unrelated edits and drops a hold when both values now agree', async () => {
    const { b } = await conflicting()
    const [held] = await b.conflicts()
    await b.write('settings.json', { ...await b.value('settings.json'), 'desktop.tea': true })
    expect(await b.checkout.choose(held!.id, 'theirs')).toBe(true)
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': true })

    const { b: other } = await conflicting()
    const [old] = await other.conflicts()
    await other.write('settings.json', { ...await other.value('settings.json'), 'desktop.sitMinutes': 90 })
    expect(await other.checkout.choose(old!.id, 'mine')).toBe(false)
    expect(await other.conflicts()).toEqual([])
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
    // The checkout itself has not moved.
    expect((await b.git('rev-list', '--count', 'HEAD')).trim()).toBe('1')
  })

  it('commits only the synced files, and leaves the others alone', async () => {
    const w = await world()
    const a = await w.mac('a')
    await w.publish({ 'persona.md': 'persona two\n' })
    await a.write('notes.txt', 'only here\n')
    await a.write('persona.md', 'persona of this Mac\n')
    await a.write('settings.json', { 'desktop.tea': false })
    expect(await a.sync()).toMatchObject(OK)
    expect(await a.read('persona.md')).toBe('persona of this Mac\n')
    expect(await w.git(w.remote, 'show', 'prefs:persona.md')).toBe('persona two\n')
    expect(await w.git(w.remote, 'ls-tree', '--name-only', 'prefs')).not.toContain('notes.txt')
  })

  it('merges again after a refused push', async () => {
    const w = await world()
    let pushes = 0
    const b = await w.mac('b', inner => async (args, options) => {
      if (args[0] === 'push' && ++pushes === 1)
        return { code: 1, stdout: '', stderr: 'non-fast-forward', timedOut: false }
      return inner(args, options)
    })
    await w.publish({ 'persona.md': 'upstream\n' })
    await b.write('settings.json', { count: 1 })
    expect(await b.sync()).toMatchObject(OK)
    expect(pushes).toBe(2)
    expect(await w.git(w.remote, 'show', 'prefs:persona.md')).toBe('upstream\n')
    expect(await w.pushed('settings.json')).toEqual({ count: 1 })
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

  it.each(['behind', 'edited', 'held', 'rename'])('stops before applying a remote file removal (%s)', async (kind) => {
    const w = await world()
    const [a, b] = [await w.mac('a'), await w.mac('b')]
    expect(await b.sync()).toMatchObject(OK)
    if (kind === 'held') {
      await a.write('settings.json', { 'desktop.sitMinutes': 90 })
      await b.write('settings.json', { 'desktop.sitMinutes': 45 })
      expect(await a.sync()).toMatchObject(OK)
      expect(await b.sync()).toMatchObject(OK)
      expect(await b.conflicts()).toHaveLength(1)
    }
    if (kind === 'edited') {
      await b.write('context-menu.json', { inner: [] })
      await b.write('settings.json', { count: 2 })
    }
    await w.publish({ 'settings.json': undefined, ...(kind === 'rename' ? { 'renamed.json': SEED['settings.json']! } : {}) })
    const snapshot = async () => ({
      file: await b.read('settings.json'),
      menu: await b.read('context-menu.json'),
      state: await readFile(b.state, 'utf8'),
      remote: await w.tip(),
    })
    const before = await snapshot()
    expect(await b.sync()).toEqual({ state: 'stopped', why: 'remote-removal', file: 'settings.json' })
    expect(await snapshot()).toEqual(before)
    await expect(b.read('renamed.json')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('tries again without the network, and keeps the edit', async () => {
    const w = await world()
    const a = await w.mac('a')
    expect(await a.sync()).toMatchObject(OK)
    await rename(w.remote, `${w.remote}.away`)
    await a.write('settings.json', { 'desktop.tea': false })
    expect(await a.sync()).toEqual({ state: 'offline', why: 'network' })
    expect(await a.value('settings.json')).toEqual({ 'desktop.tea': false })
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

  it('goes on after it was killed between the push and the files', async () => {
    const w = await world()
    const a = await w.mac('a')
    let die = false
    let turns = 0
    // The second turn of a run is the one that writes.
    const b = await w.mac('b', undefined, job => die && ++turns === 2 ? Promise.reject(new Error('killed')) : job())
    expect(await b.sync()).toMatchObject(OK)
    await a.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 90, 'desktop.meal': false })
    await a.sync()
    await b.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 45, 'desktop.tea': false })
    const state = await readFile(b.state, 'utf8')
    die = true
    await expect(b.sync()).rejects.toThrow('killed')
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': false })
    expect(await b.value('settings.json')).not.toHaveProperty('desktop.meal')
    expect(await readFile(b.state, 'utf8')).toBe(state)
    const head = await w.tip()

    die = false
    expect(await b.sync()).toEqual({ state: 'ok', changed: ['settings.json'] })
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 45, 'desktop.meal': false, 'desktop.tea': false })
    expect(await b.conflicts()).toMatchObject([{ mine: 45, theirs: 90 }])
    expect(await w.tip()).toBe(head)
  })

  /** A Mac whose next push first does what `during` says, as you would while the network is slow. */
  async function slow(w: Awaited<ReturnType<typeof world>>) {
    const meanwhile: { during?: () => Promise<unknown> } = {}
    const b = await w.mac('b', inner => async (args, options) => {
      if (args[0] === 'push') {
        const job = meanwhile.during
        meanwhile.during = undefined
        await job?.()
      }
      return inner(args, options)
    })
    return { b, meanwhile }
  }

  it('keeps an edit made while the push runs, and takes what came in', async () => {
    const w = await world()
    const a = await w.mac('a')
    const { b, meanwhile } = await slow(w)
    await a.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 90 })
    await a.sync()
    const mine = { 'description': 'example', 'desktop.sitMinutes': 60, 'desktop.tea': false }
    await b.write('settings.json', mine)
    meanwhile.during = () => b.write('settings.json', { ...mine, 'desktop.tea': true })
    expect(await b.sync()).toMatchObject(OK)
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': true })
    expect(await b.sync()).toMatchObject(OK)
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90, 'desktop.tea': true })
    expect(await b.conflicts()).toEqual([])
  })

  it.each(['mine', 'theirs'] as const)('keeps the choice of %s made while the push runs', async (choice) => {
    const w = await world()
    const a = await w.mac('a')
    const { b, meanwhile } = await slow(w)
    await a.write('settings.json', { 'desktop.sitMinutes': 90 })
    await a.sync()
    await b.write('settings.json', { 'desktop.sitMinutes': 45 })
    await b.sync()
    const [held] = await b.conflicts()
    await a.sync()
    await a.write('settings.json', { ...await a.value('settings.json'), 'desktop.greet': false })
    await a.sync()
    await b.write('settings.json', { ...await b.value('settings.json'), 'desktop.net': false })
    meanwhile.during = () => b.checkout.choose(held!.id, choice)
    expect(await b.sync()).toMatchObject(OK)
    expect(await b.conflicts()).toEqual([])
    expect(await b.sync()).toMatchObject(OK)
    const chosen = { 'desktop.sitMinutes': choice === 'mine' ? 45 : 90, 'desktop.greet': false, 'desktop.net': false }
    expect(await b.value('settings.json')).toMatchObject(chosen)
    expect(await w.pushed('settings.json')).toMatchObject(chosen)
  })
})

describe('the git checkout in the folder', SLOW, () => {
  it.each(['MERGE_HEAD', 'rebase-merge', 'CHERRY_PICK_HEAD', 'index.lock', 'staged', 'detached'])('is not changed, and the sync goes on (%s)', async (kind) => {
    const w = await world()
    const a = await w.mac('a')
    if (kind === 'staged') {
      await a.write('settings.json', { 'desktop.tea': true })
      await a.git('add', 'settings.json')
    }
    else if (kind === 'detached') {
      await a.git('checkout', '-q', '--detach')
    }
    else if (kind === 'rebase-merge') {
      await mkdir(join(a.folder, '.git', kind))
    }
    else {
      await writeFile(join(a.folder, '.git', kind), await a.git('rev-parse', 'HEAD'))
    }
    await a.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 60, 'desktop.tea': false })
    await a.write('persona.md', 'not committed\n')
    await w.publish({ 'context-menu.json': json({ inner: ['b'] }) })
    const before = await gitState(a.folder)

    expect(await a.sync()).toEqual({ state: 'ok', changed: ['context-menu.json'] })
    await a.write('voice-vocabulary.json', { words: ['two'] })
    expect(await a.sync()).toMatchObject(OK)
    expect(await gitState(a.folder)).toEqual(before)
    expect(await a.read('persona.md')).toBe('not committed\n')
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.tea': false })
  })

  it('stops at the marks of a merge left half done in a synced file, and pushes nothing', async () => {
    const w = await world()
    const a = await w.mac('a')
    await a.git('checkout', '-q', '-b', 'other')
    await a.commit({ 'settings.json': json({ count: 1 }) })
    await a.git('checkout', '-q', 'prefs')
    await a.commit({ 'settings.json': json({ count: 2 }) })
    await expect(a.git('merge', '-q', 'other')).rejects.toThrow()
    const before = await gitState(a.folder)
    const head = await w.tip()
    expect(await a.sync()).toEqual({ state: 'stopped', why: 'broken-file', file: 'settings.json' })
    expect(await w.tip()).toBe(head)
    await a.write('settings.json', { count: 3 })
    expect(await a.sync()).toMatchObject(OK)
    expect(await w.pushed('settings.json')).toEqual({ count: 3 })
    expect(await gitState(a.folder)).toEqual(before)
  })

  it('gives its held items, unpushed commits and edits to the first run, which makes one commit', async () => {
    const w = await world()
    const b = await w.mac('b')
    // As the sync in the checkout left it: up to date once, with a held item, a commit that never got out, and an edit.
    await w.publish({ 'settings.json': json({ 'description': 'example', 'desktop.sitMinutes': 90 }) })
    await b.git('pull', '-q')
    await writeFile(join(b.folder, '.git', 'natsume-sync.json'), JSON.stringify({
      holds: [{ file: 'settings.json', path: ['desktop.sitMinutes'], mine: 45, theirs: 90 }],
      lastOk: 5,
      pending: { head: 'left over', index: 'left over' },
    }))
    await b.write('settings.json', { 'description': 'example', 'desktop.sitMinutes': 45 })
    await b.commit({ 'context-menu.json': json({ inner: ['offline'] }) })
    await b.write('voice-vocabulary.json', { words: ['not committed'] })
    await w.publish({ 'private-vocab.json': json({ words: ['other'] }) })
    const before = await gitState(b.folder)
    const head = await w.tip()

    expect(await b.sync()).toEqual({ state: 'ok', changed: ['private-vocab.json'] })
    expect(await b.value('settings.json')).toMatchObject({ 'desktop.sitMinutes': 45 })
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 90 })
    expect(await w.pushed('context-menu.json')).toEqual({ inner: ['offline'] })
    expect(await w.pushed('voice-vocabulary.json')).toEqual({ words: ['not committed'] })
    expect(await b.conflicts()).toMatchObject([{ file: 'settings.json', path: ['desktop.sitMinutes'], mine: 45, theirs: 90 }])
    expect((await w.git(w.remote, 'log', '--format=%P', `${head}..prefs`)).trim()).toBe(head)
    const after = await w.tip()
    expect(await b.sync()).toEqual({ state: 'ok', changed: [] })
    expect(await w.tip()).toBe(after)
    expect(await gitState(b.folder)).toEqual(before)
  })

  it('is taken over by the first run that reaches the remote', async () => {
    const w = await world()
    const a = await w.mac('a')
    await rename(w.remote, `${w.remote}.away`)
    await a.write('settings.json', { 'desktop.tea': false })
    expect(await a.sync()).toEqual({ state: 'offline', why: 'network' })
    await expect(readFile(a.state)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await a.checkout.view()).toEqual({ conflicts: [] })
    await rename(`${w.remote}.away`, w.remote)
    expect(await a.sync()).toMatchObject(OK)
    expect(await w.pushed('settings.json')).toEqual({ 'desktop.tea': false })
  })

  it('is not needed after the first run', async () => {
    const w = await world()
    const a = await w.mac('a')
    expect(await a.sync()).toMatchObject(OK)
    await rm(join(a.folder, '.git'), { recursive: true })
    await a.write('settings.json', { 'desktop.tea': false })
    expect(await a.sync()).toMatchObject(OK)
    expect(await w.pushed('settings.json')).toEqual({ 'desktop.tea': false })
  })

  it('does not give the address again: a new one is set in the repository of the extension', async () => {
    const w = await world()
    const a = await w.mac('a')
    expect(await a.sync()).toMatchObject(OK)
    const moved = join(w.root, 'moved.git')
    await cp(w.remote, moved, { recursive: true })
    const old = await w.tip()
    await w.git(w.root, `--git-dir=${a.checkout.repository}`, 'remote', 'set-url', 'origin', moved)
    expect(await a.sync()).toEqual({ state: 'ok', changed: [] })
    expect((await w.git(moved, 'rev-parse', 'prefs')).trim()).toBe(old)
    await a.write('settings.json', { 'desktop.tea': false })
    expect(await a.sync()).toMatchObject(OK)
    expect(JSON.parse(await w.git(moved, 'show', 'prefs:settings.json'))).toEqual({ 'desktop.tea': false })
    expect((await w.git(moved, 'rev-list', '--count', `${old}..prefs`)).trim()).toBe('1')
    expect(await w.tip()).toBe(old)
  })
})

describe('a folder that is not synced or not in order', SLOW, () => {
  it('is off without a checkout and without an upstream, and another folder has its own base', async () => {
    const w = await world()
    const a = await w.mac('a')
    const plain = join(w.root, 'plain')
    await mkdir(plain)
    const alone = () => new PrefsCheckout(plain, a.data, createGit(plain, w.env))
    expect(await alone().sync()).toEqual({ state: 'off', why: 'no-checkout' })
    // A folder inside another checkout is not the checkout of the preferences.
    const inside = join(a.folder, 'inside')
    await mkdir(inside)
    expect(await new PrefsCheckout(inside, a.data, createGit(inside, w.env)).sync()).toEqual({ state: 'off', why: 'no-checkout' })
    await a.git('branch', '--unset-upstream')
    expect(await a.sync()).toEqual({ state: 'off', why: 'upstream' })
    expect((await a.checkout.view()).problem).toEqual({ state: 'off', why: 'upstream' })
    await a.git('branch', '--set-upstream-to=origin/prefs')
    expect(await a.sync()).toMatchObject(OK)
    // What was synced from one folder says nothing about the files of another.
    await writeFile(join(plain, 'settings.json'), json({ count: 1 }))
    expect(await alone().sync()).toEqual({ state: 'off', why: 'no-checkout' })
    expect(await w.pushed('settings.json')).toMatchObject({ 'desktop.sitMinutes': 60 })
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
    const b = await w.mac('b')
    await w.publish({ 'context-menu.json': '{"inner": ' })
    expect(await b.sync()).toEqual({ state: 'stopped', why: 'broken-remote', file: 'context-menu.json' })
    expect(await b.value('context-menu.json')).toEqual({ inner: ['a'] })
  })

  it('stops when what it holds cannot be read', async () => {
    const w = await world()
    const a = await w.mac('a')
    const old = join(a.folder, '.git', 'natsume-sync.json')
    await writeFile(old, 'not JSON')
    expect(await a.sync()).toEqual({ state: 'stopped', why: 'state-file' })
    await rm(old)
    expect(await a.sync()).toMatchObject(OK)
    await writeFile(a.state, 'not JSON')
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
      // The calls to the remote. The first run also fetches from the folder, which needs no ssh.
      if ((args[0] === 'fetch' || args[0] === 'push') && args.includes('origin'))
        seen.push(options?.env?.GIT_SSH_COMMAND ?? '')
      return inner(args, options)
    })
    await a.sync()
    expect(seen.length).toBeGreaterThan(0)
    for (const command of seen)
      expect(command).toContain('-o BatchMode=yes')
  })
})

it('syncs motion both ways from a legacy file and keeps an opt-out across unrelated edits', SLOW, async () => {
  const name = 'settings.json'
  const old = LEGACY_NAMES[name]!
  const w = await world({ [old]: json({ 'roam.wander': false }) })
  const [a, b] = [await w.mac('a'), await w.mac('b')]
  const file = (folder: string) => ({ path: join(folder, name), read: join(folder, old) })
  expect((await changeSettings(file(a.folder), { 'motion.followBeat': false })).ok).toBe(true)
  expect((await changeSettings(file(b.folder), { 'motion.activity': 'lively' })).ok).toBe(true)
  for (const side of [a, b, a])
    expect(await side.sync()).toMatchObject(OK)
  const shared = { 'motion.activity': 'lively', 'motion.followBeat': false, 'roam.wander': false }
  for (const side of [a, b])
    expect(await side.value(name)).toMatchObject(shared)
  await changeSettings(file(b.folder), { 'desktop.tea': false, 'motion.activity': 'quiet' })
  for (const side of [b, a])
    expect(await side.sync()).toMatchObject(OK)
  expect(await a.value(name)).toMatchObject({ ...shared, 'motion.activity': 'quiet', 'desktop.tea': false })
  expect(await w.pushed(old)).toEqual({ 'roam.wander': false })
})

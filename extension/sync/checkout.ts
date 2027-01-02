/**
 * One sync of the shared settings. The folder of `settings.json` is only a folder of files: the extension has a
 * bare repository of its own for the history, and never changes the git state of that folder. See
 * `docs/settings-sync.md`.
 *
 * The `base` is the commit of `prefs` that the files of this Mac were last brought up to. One run fetches
 * `prefs`, merges each file three ways (the base, the file here, the fetched one), commits what differs on top of
 * the fetched commit, pushes it, and only then writes the files and records the new base. So a run that is broken
 * off anywhere is done again from the same base.
 *
 * An item that both sides changed keeps the value of the other side on the branch, and the value of this Mac in
 * the file here. The held items are kept beside the base until you choose.
 *
 * The first run takes the address of the remote, the base and the held items from the git checkout in the folder,
 * which the sync worked in before. That checkout is only read.
 *
 * No value of a file and no output of git leaves this module in a result, except the two values of a held item,
 * which the settings window shows.
 */
import type { Git, GitOptions, GitResult } from './git'
import type { Conflict, TextMerge } from './merge'

import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { textMerge } from './git'
import { ALL_SYNC_FILES, getAt, LEGACY_NAMES, loadObject, mergeText, mergeValue, render, same, setAt } from './merge'

export const BRANCH = 'prefs'
/** Where the fetched branch of the remote is kept, and the branch of the checkout on the first run. */
const FETCHED = 'refs/natsume-sync/prefs'
const CHECKOUT = 'refs/natsume-sync/checkout'
const STATE_FILE = 'natsume-sync.json'

/** `switch`: switched off on this Mac, so the folder was not looked at (`schedule.ts`). */
export type OffWhy = 'no-checkout' | 'upstream' | 'switch'
export type StopWhy = 'broken-file' | 'broken-remote' | 'not-a-file' | 'remote-removal' | 'unrelated' | 'state-file' | 'identity' | 'git'
export type OfflineWhy = 'network' | 'login' | 'timeout' | 'rejected' | 'no-remote-branch'

export type SyncResult =
  | { state: 'ok', changed: string[] }
  | { state: 'off', why: OffWhy }
  | { state: 'stopped', why: StopWhy, file?: string }
  | { state: 'offline', why: OfflineWhy }

export interface HeldItem extends Conflict {
  file: string
}

export interface ShownConflict extends HeldItem {
  /** It changes when either value changes, so a choice goes to what was on the screen. */
  id: string
}

export type Choice = 'mine' | 'theirs'

/** Runs a job while nobody else writes the files. */
export type Exclusive = <T>(job: () => Promise<T>) => Promise<T>

interface SyncState {
  base: string
  holds: HeldItem[]
  lastOk?: number
}

interface Entry {
  mode: string
  sha: string
}

/** What one run has decided before it pushes. */
interface Plan {
  /** What the branch is to be, and the next base. */
  head: string
  holds: HeldItem[]
  /** The holds the plan was made from: one that is gone after the push was chosen meanwhile. */
  before: HeldItem[]
  /** The files to write here, with the text each one had when it was merged. */
  writes: Array<{ name: string, read: string | undefined, text: string }>
}

class Halt extends Error {
  constructor(readonly result: Exclude<SyncResult, { state: 'ok' }>) {
    super(result.why)
  }
}

const stopped = (why: StopWhy, file?: string): Halt => new Halt({ state: 'stopped', why, ...(file === undefined ? {} : { file }) })
const off = (why: OffWhy): Halt => new Halt({ state: 'off', why })

const exists = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

async function writeAtomic(path: string, text: string, mode?: number): Promise<void> {
  const temporary = `${path}.${process.pid}.sync.tmp`
  try {
    await writeFile(temporary, text, mode === undefined ? {} : { mode })
    await rename(temporary, path)
  }
  finally {
    await rm(temporary, { force: true })
  }
}

/** The state of a sync, or the one an older version left in the checkout, which had no `base`. */
async function loadState(path: string): Promise<Partial<SyncState> & { holds: HeldItem[] } | undefined> {
  // A state that cannot be read must not count as empty: the held values of this Mac would be committed.
  try {
    const value = JSON.parse(await readFile(path, 'utf8')) as SyncState
    if (!value.holds.every(item => ALL_SYNC_FILES.includes(item.file) && Array.isArray(item.path)))
      throw new Error('holds')
    return value
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw stopped('state-file')
  }
}

export function conflictId(item: HeldItem): string {
  const side = (value: unknown): unknown[] => value === undefined ? [] : [value]
  return createHash('sha256').update(JSON.stringify([item.file, item.path, side(item.mine), side(item.theirs)])).digest('hex').slice(0, 16)
}

/** The item of a hold, whatever its values are. */
const itemOf = (item: HeldItem): string => JSON.stringify([item.file, item.path])

/** Whether one of the two paths is the other one or holds it. */
const overlaps = (a: readonly string[], b: readonly string[]): boolean => a.slice(0, b.length).every((key, at) => key === b[at])

function failureOf(result: GitResult): OfflineWhy {
  if (result.timedOut)
    return 'timeout'
  if (/couldn't find remote ref/i.test(result.stderr))
    return 'no-remote-branch'
  if (/authentication failed|could not read (?:username|password)|permission denied|terminal prompts disabled|host key verification/i.test(result.stderr))
    return 'login'
  return 'network'
}

export class PrefsCheckout {
  private readonly textual: TextMerge
  /** The repository of the extension for this folder. Another folder has another one, with its own base. */
  readonly repository: string

  /** `data`: the folder of the extension for its own files. `git` runs in `folder`. */
  constructor(
    readonly folder: string,
    data: string,
    private readonly git: Git,
    private readonly exclusive: Exclusive = job => job(),
    private readonly now: () => number = Date.now,
  ) {
    this.textual = textMerge(git)
    this.repository = join(data, `sync-${createHash('sha256').update(folder).digest('hex').slice(0, 16)}.git`)
  }

  /** One run. It does not throw for a state of the folder or of the network. */
  async sync(): Promise<SyncResult> {
    try {
      // A push that is refused means that the other side moved: fetch and merge once more.
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!await this.readState())
          await this.prepare()
        const result = await this.remoteCall(['fetch', '--no-tags', 'origin', `+refs/heads/${BRANCH}:${FETCHED}`])
        if (result.code !== 0)
          return { state: 'offline', why: failureOf(result) }
        const fetched = (await this.run(['rev-parse', '--verify', FETCHED])).trim()
        const plan = await this.exclusive(async () => this.plan(await this.readState() ?? await this.takeOver(fetched), fetched))
        if (plan.head !== fetched) {
          const pushed = await this.remoteCall(['push', '--porcelain', 'origin', `${plan.head}:refs/heads/${BRANCH}`])
          if (pushed.code !== 0) {
            const refused = /^!\t/m.test(pushed.stdout) || /non-fast-forward|fetch first/i.test(pushed.stderr)
            if (refused && attempt === 0)
              continue
            return { state: 'offline', why: refused ? 'rejected' : failureOf(pushed) }
          }
        }
        return { state: 'ok', changed: await this.exclusive(() => this.writeBack(plan)) }
      }
      return { state: 'offline', why: 'rejected' }
    }
    catch (error) {
      if (error instanceof Halt)
        return error.result
      throw error
    }
  }

  /**
   * What the window shows beside the result of the last run: the held items and the last time it worked.
   * `problem`: why the folder cannot be synced.
   */
  async view(): Promise<{ conflicts: ShownConflict[], lastOk?: number, problem?: SyncResult }> {
    try {
      const state = await this.readState()
      if (!state) {
        await this.checkoutRemote()
        return { conflicts: [] }
      }
      return {
        conflicts: state.holds.map(item => ({ ...item, id: conflictId(item) })),
        ...(state.lastOk === undefined ? {} : { lastOk: state.lastOk }),
      }
    }
    catch (error) {
      if (error instanceof Halt)
        return { conflicts: [], problem: error.result }
      throw error
    }
  }

  /**
   * Ends one held item. `mine`: the next run commits and pushes the value of this Mac. `theirs`: the value of the
   * branch is written here now. `false`: the item is not there any more, or changed since it was shown.
   */
  async choose(id: string, choice: Choice): Promise<boolean> {
    try {
      return await this.exclusive(async () => {
        const state = await this.readState()
        const held = state?.holds.find(item => conflictId(item) === id)
        if (!state || !held)
          return false
        const text = await this.read(held.file)
        const local = text === undefined ? {} : loadObject(held.file, text)
        if (!local)
          return false
        const mine = getAt(local, held.path)
        const holds = state.holds.filter(item => item !== held)
        if (!same(mine, held.mine)) {
          if (!same(mine, held.theirs))
            holds.push({ ...held, mine })
          await this.writeState({ ...state, holds })
          return false
        }
        if (choice === 'theirs')
          await writeAtomic(join(this.folder, held.file), render(held.file, setAt(local, held.path, held.theirs)))
        await this.writeState({ ...state, holds })
        return true
      })
    }
    catch (error) {
      if (error instanceof Halt)
        return false
      throw error
    }
  }

  // ---- git, in the repository of the extension

  private own(args: readonly string[], options: GitOptions = {}): Promise<GitResult> {
    return this.git(args, { ...options, env: { ...options.env, GIT_DIR: this.repository } })
  }

  private async run(args: readonly string[], options?: GitOptions): Promise<string> {
    const result = await this.own(args, options)
    if (result.code !== 0)
      throw stopped(/please tell me who you are|unable to auto-detect email|empty ident/i.test(result.stderr) ? 'identity' : 'git')
    return result.stdout
  }

  private async remoteCall(args: readonly string[]): Promise<GitResult> {
    const configured = (await this.own(['config', '--get', 'core.sshCommand'])).stdout.trim()
    const ssh = process.env.GIT_SSH_COMMAND || configured || 'ssh'
    return this.own(args, { remote: true, env: { GIT_SSH_COMMAND: `${ssh} -o BatchMode=yes -o ConnectTimeout=15` } })
  }

  /** The synced files of a commit. */
  private async tree(revision: string): Promise<Map<string, Entry>> {
    const out = await this.run(['ls-tree', '-z', revision, '--', ...ALL_SYNC_FILES])
    const tree = new Map<string, Entry>()
    for (const line of out.split('\0').filter(Boolean)) {
      const [info, name] = line.split('\t') as [string, string]
      const [mode, type, sha] = info.split(' ') as [string, string, string]
      if (type !== 'blob' || mode === '120000')
        throw stopped('not-a-file', name)
      tree.set(name, { mode, sha })
    }
    return tree
  }

  private blob(sha: string): Promise<string> {
    return this.run(['cat-file', 'blob', sha])
  }

  /** A commit on top of `parent` with other texts for some files, made in an index of its own. */
  private async commit(parent: string, entries: ReadonlyMap<string, Entry>): Promise<string> {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-sync-'))
    try {
      const env = { GIT_INDEX_FILE: join(folder, 'index') }
      await this.run(['read-tree', parent], { env })
      const input = [...entries].map(([name, entry]) => `${entry.mode} ${entry.sha}\t${name}\0`).join('')
      await this.run(['update-index', '-z', '--index-info'], { env, input })
      const tree = (await this.run(['write-tree'], { env })).trim()
      return (await this.run(['commit-tree', tree, '-p', parent, '-m', `同步夏目偏好：${[...entries.keys()].join('、')}`])).trim()
    }
    finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  // ---- the first run: what is taken from the checkout, which is only read

  /** The remote of `prefs` in the checkout. Also says why a folder without a base is not synced. */
  private async checkoutRemote(): Promise<string> {
    // Without `.git` git is not run at all: on a Mac without the developer tools a call of git opens a dialog.
    if (!await exists(join(this.folder, '.git')))
      throw off('no-checkout')
    const top = (await this.git(['rev-parse', '--show-toplevel'])).stdout.trim()
    if (top === '')
      throw stopped('git')
    if (await realpath(top) !== await realpath(this.folder))
      throw off('no-checkout')
    const remote = (await this.git(['config', '--get', `branch.${BRANCH}.remote`])).stdout.trim()
    const merge = (await this.git(['config', '--get', `branch.${BRANCH}.merge`])).stdout.trim()
    if (remote === '' || remote === '.' || remote.startsWith('-') || merge !== `refs/heads/${BRANCH}`)
      throw off('upstream')
    return remote
  }

  /** Makes the repository of the extension, with the address of the remote and what git needs to commit and sign in. */
  private async prepare(): Promise<void> {
    const url = await this.git(['remote', 'get-url', await this.checkoutRemote()])
    if (url.code !== 0 || (await this.git(['init', '--bare', '--quiet', this.repository])).code !== 0)
      throw stopped('git')
    await this.run(['config', 'remote.origin.url', url.stdout.trim()])
    // The base must stay, also when the history of the remote is replaced.
    await this.run(['config', 'gc.auto', '0'])
    for (const key of ['user.name', 'user.email', 'core.sshCommand']) {
      const value = await this.git(['config', '--local', '--get', key])
      if (value.code === 0)
        await this.run(['config', key, value.stdout.trim()])
    }
  }

  /** The base is where `prefs` of the checkout and of the remote part: a commit that was not pushed is an edit of this Mac. */
  private async takeOver(fetched: string): Promise<SyncState> {
    await this.run(['fetch', '--no-tags', this.folder, `+refs/heads/${BRANCH}:${CHECKOUT}`])
    const base = await this.own(['merge-base', CHECKOUT, fetched])
    if (base.code !== 0)
      throw stopped('unrelated')
    const gitDir = (await this.git(['rev-parse', '--absolute-git-dir'])).stdout.trim()
    const old = await loadState(join(gitDir, STATE_FILE))
    const state = { base: base.stdout.trim(), holds: old?.holds ?? [], lastOk: old?.lastOk }
    await this.writeState(state)
    return state
  }

  // ---- the files and the state

  private async readState(): Promise<SyncState | undefined> {
    const state = await loadState(join(this.repository, STATE_FILE))
    if (state && typeof state.base !== 'string')
      throw stopped('state-file')
    return state as SyncState | undefined
  }

  private writeState(state: SyncState): Promise<void> {
    return writeAtomic(join(this.repository, STATE_FILE), JSON.stringify(state), 0o600)
  }

  /** The text of a synced file in the folder. `undefined`: there is none. */
  private async read(name: string): Promise<string | undefined> {
    const path = join(this.folder, name)
    try {
      if (!(await lstat(path)).isFile())
        throw stopped('not-a-file', name)
      return await readFile(path, 'utf8')
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return undefined
      throw error
    }
  }

  // ---- the merge, and what it writes after the push

  /** Merges the files here with the fetched commit. No file of the folder is changed but a copy of an old name. */
  private async plan(state: SyncState, fetched: string): Promise<Plan> {
    const [before, theirs] = [await this.tree(state.base), await this.tree(fetched)]
    const entries = new Map<string, Entry>()
    const holds: HeldItem[] = []
    const writes: Plan['writes'] = []

    for (const name of ALL_SYNC_FILES) {
      const [b, t] = [before.get(name), theirs.get(name)]
      // A removal is not carried, in either direction: one by mistake must not reach the other Macs.
      if (b && !t)
        throw stopped('remote-removal', name)
      const old = LEGACY_NAMES[name]
      let local = await this.read(name)
      // A file that has only its old name gets a copy under the new one.
      if (local === undefined && !b && old !== undefined) {
        const text = await this.read(old)
        if (text !== undefined && loadObject(old, text)) {
          await writeAtomic(join(this.folder, name), text)
          local = text
        }
      }

      const held = state.holds.filter(item => item.file === name)
      const base = b && await this.blob(b.sha)
      const remote = t && await this.blob(t.sha)
      if (local === undefined && remote === undefined) {
        holds.push(...held)
        continue
      }
      const baseValue = base === undefined ? undefined : loadObject(name, base)
      const theirValue = remote === undefined ? undefined : loadObject(name, remote)
      const value = local === undefined ? undefined : loadObject(name, local)
      if (remote !== undefined && remote !== base && !theirValue)
        throw stopped('broken-remote', name)
      if (local !== undefined && local !== base && local !== remote && !value)
        throw stopped('broken-file', name)

      // What this Mac gives to the others: its file, with the held items as the base has them.
      let give = local
      let giveValue: unknown = value
      let kept = held
      if (value && held.length > 0) {
        kept = []
        for (const item of held) {
          const mine = getAt(value, item.path)
          const shared = getAt(baseValue, item.path)
          // Both agree again: the question is gone.
          if (same(mine, shared))
            continue
          kept.push({ ...item, mine })
          giveValue = setAt(giveValue, item.path, shared)
        }
        give = render(name, giveValue)
      }

      let merged: string
      let conflicts: Conflict[] = []
      if (remote === undefined) {
        merged = give!
      }
      else if (give === undefined || same(giveValue, theirValue) || same(giveValue, baseValue)) {
        merged = remote
      }
      else if (same(theirValue, baseValue)) {
        merged = give
      }
      else {
        // Two Macs that each copied the old name to the new one: the common version is that of the old name.
        const other = old === undefined ? undefined : before.get(old)
        const result = await mergeText(name, base ?? (other ? await this.blob(other.sha) : ''), give, remote, this.textual)
        const resultValue = loadObject(name, result.text)
        if (result.conflicts.some(item => item.path.length === 0) || !resultValue)
          throw stopped('broken-remote', name)
        conflicts = result.conflicts
        merged = same(resultValue, theirValue) ? remote : result.text
      }

      const mergedValue = loadObject(name, merged)
      const open = kept.filter(item => !conflicts.some(next => overlaps(next.path, item.path)))
      const mine: HeldItem[] = []
      for (const item of [...open, ...conflicts]) {
        const other = getAt(mergedValue, item.path)
        if (!same(item.mine, other))
          mine.push({ file: name, path: item.path, mine: item.mine, theirs: other })
      }
      holds.push(...mine)

      if (merged !== remote) {
        const sha = (await this.run(['hash-object', '-w', '--stdin'], { input: merged })).trim()
        entries.set(name, { mode: t?.mode ?? '100644', sha })
      }

      // A file that was removed here stays away until the other side changes it.
      if (local === undefined && remote === base)
        continue
      let here: unknown = mergedValue
      for (const item of mine)
        here = setAt(here, item.path, item.mine)
      if (!same(here, value))
        writes.push({ name, read: local, text: mine.length > 0 ? render(name, here) : merged })
    }

    const head = entries.size > 0 ? await this.commit(fetched, entries) : fetched
    return { head, holds, before: state.holds, writes }
  }

  /** After the push: the files, and then the new base. Broken off in between, the run is done again. */
  private async writeBack({ head, holds, before, writes }: Plan): Promise<string[]> {
    const state = (await this.readState())!
    const written: string[] = []
    for (const { name, read, text } of writes) {
      const now = await this.read(name)
      let next = text
      if (now !== read) {
        // Edited or removed while the push ran. What was done here since wins over what came in.
        if (now === undefined)
          continue
        const value = loadObject(name, now)
        if (!value)
          throw stopped('broken-file', name)
        const old = read === undefined ? undefined : loadObject(name, read)
        next = render(name, mergeValue(old, loadObject(name, text), value, [], []))
      }
      await writeAtomic(join(this.folder, name), next)
      written.push(name)
    }
    const open = new Set(state.holds.map(itemOf))
    const chosen = new Set(before.map(itemOf).filter(item => !open.has(item)))
    await this.writeState({ base: head, holds: holds.filter(item => !chosen.has(itemOf(item))), lastOk: this.now() })
    return written
  }
}

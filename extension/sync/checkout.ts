/**
 * One sync of the shared settings: the folder of `settings.json` is a git checkout of the branch `prefs` with an
 * upstream. The steps: commit what changed here (the synced files only), fetch, merge item by item, bring the
 * folder up to date, and push `prefs`. See `docs/settings-sync.md`.
 *
 * The checkout never enters a merge or a rebase: the merge commit is made in an index of its own, and the folder
 * moves to it only when it is complete. Nothing is forced, reset, or stashed. A state that is not expected stops
 * the run, and nothing is changed.
 *
 * An item that both sides changed keeps the value of the other side on the branch, and the value of this Mac in
 * the file here, which is not committed. The held items are kept in the git folder until you choose.
 *
 * No value of a file and no output of git leaves this module in a result, except the two values of a held item,
 * which the settings window shows.
 */
import type { Git, GitResult } from './git'
import type { Conflict, JsonObject, TextMerge } from './merge'

import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'

import { textMerge } from './git'
import { ALL_SYNC_FILES, getAt, LEGACY_NAMES, loadObject, mergeText, render, same, setAt } from './merge'

export const BRANCH = 'prefs'
/** Where the fetched branch of the other side is kept. It does not depend on the refspec of the remote. */
const FETCHED = 'refs/natsume-sync/prefs'
const STATE_FILE = 'natsume-sync.json'

/** `switch`: switched off on this Mac, so the checkout was not looked at (`schedule.ts`). */
export type OffWhy = 'no-checkout' | 'branch' | 'upstream' | 'switch'
export type StopWhy = 'merging' | 'rebasing' | 'busy' | 'unknown-state' | 'broken-file' | 'broken-remote' | 'not-a-file' | 'manual' | 'local-changes' | 'unrelated' | 'state-file' | 'identity' | 'git'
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
  holds: HeldItem[]
  lastOk?: number
}

interface Entry {
  mode: string
  sha: string
}

type Tree = ReadonlyMap<string, Entry>

interface Checkout {
  gitDir: string
  remote: string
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

export function conflictId(item: HeldItem): string {
  const side = (value: unknown): unknown[] => value === undefined ? [] : [value]
  return createHash('sha256').update(JSON.stringify([item.file, item.path, side(item.mine), side(item.theirs)])).digest('hex').slice(0, 16)
}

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

  constructor(
    readonly folder: string,
    private readonly git: Git,
    private readonly exclusive: Exclusive = job => job(),
    private readonly now: () => number = Date.now,
  ) {
    this.textual = textMerge(git)
  }

  /** One run. It does not throw for a state of the checkout or of the network. */
  async sync(): Promise<SyncResult> {
    try {
      const checkout = await this.inspect()
      await this.exclusive(async () => {
        await this.expectClean(checkout)
        await this.commitLocal(checkout)
      })
      const changed = new Set<string>()
      // A push that is refused means that the other side moved: fetch and merge once more.
      for (let attempt = 0; attempt < 2; attempt++) {
        const fetched = await this.remoteCall(['fetch', '--no-tags', checkout.remote, `+refs/heads/${BRANCH}:${FETCHED}`])
        if (fetched.code !== 0)
          return { state: 'offline', why: failureOf(fetched) }
        await this.exclusive(async () => {
          await this.expectClean(checkout)
          await this.commitLocal(checkout)
          for (const name of await this.mergeAndApply(checkout))
            changed.add(name)
        })
        const head = await this.head()
        if (!await this.isAncestor(head, FETCHED)) {
          const pushed = await this.remoteCall(['push', '--porcelain', checkout.remote, `${head}:refs/heads/${BRANCH}`])
          if (pushed.code !== 0) {
            const refused = /^!\t/m.test(pushed.stdout) || /non-fast-forward|fetch first/i.test(pushed.stderr)
            if (refused && attempt === 0)
              continue
            return { state: 'offline', why: refused ? 'rejected' : failureOf(pushed) }
          }
        }
        await this.exclusive(async () => {
          const state = await this.readState(checkout.gitDir)
          await this.writeState(checkout.gitDir, { ...state, lastOk: this.now() })
        })
        return { state: 'ok', changed: [...changed] }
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
   * `problem`: why the folder cannot be worked with now.
   */
  async view(): Promise<{ conflicts: ShownConflict[], lastOk?: number, problem?: SyncResult }> {
    try {
      // Not while a run writes: its own `index.lock` would read as another git.
      const state = await this.exclusive(async () => this.readState((await this.inspect()).gitDir))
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
        const checkout = await this.inspect()
        const state = await this.readState(checkout.gitDir)
        const held = state.holds.find(item => conflictId(item) === id)
        if (!held)
          return false
        if (choice === 'theirs') {
          const committed = (await this.tree('HEAD')).get(held.file)
          const branch = committed ? loadObject(held.file, await this.blob(committed.sha)) : {}
          const text = await this.read(held.file)
          const mine = text === undefined ? {} : loadObject(held.file, text)
          if (!branch || !mine)
            return false
          await writeAtomic(join(this.folder, held.file), render(held.file, setAt(mine, held.path, getAt(branch, held.path))))
        }
        await this.writeState(checkout.gitDir, { ...state, holds: state.holds.filter(item => item !== held) })
        return true
      })
    }
    catch (error) {
      if (error instanceof Halt)
        return false
      throw error
    }
  }

  // ---- git

  private async run(args: readonly string[], options?: Parameters<Git>[1]): Promise<string> {
    const result = await this.git(args, options)
    if (result.code !== 0)
      throw stopped(/please tell me who you are|unable to auto-detect email|empty ident/i.test(result.stderr) ? 'identity' : 'git')
    return result.stdout
  }

  private async remoteCall(args: readonly string[]): Promise<GitResult> {
    const configured = (await this.git(['config', '--get', 'core.sshCommand'])).stdout.trim()
    const ssh = process.env.GIT_SSH_COMMAND || configured || 'ssh'
    return this.git(args, { remote: true, env: { GIT_SSH_COMMAND: `${ssh} -o BatchMode=yes -o ConnectTimeout=15` } })
  }

  private async head(): Promise<string> {
    return (await this.run(['rev-parse', '--verify', 'HEAD'])).trim()
  }

  private async isAncestor(older: string, newer: string): Promise<boolean> {
    return (await this.git(['merge-base', '--is-ancestor', older, newer])).code === 0
  }

  private async tree(revision: string): Promise<Tree> {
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

  private async hash(text: string): Promise<string> {
    return (await this.run(['hash-object', '-w', '--stdin'], { input: text })).trim()
  }

  /** Sets some entries of an index. `undefined` takes the file out. */
  private async setEntries(entries: ReadonlyMap<string, Entry | undefined>, env: Record<string, string> = {}): Promise<void> {
    for (const [name, entry] of entries) {
      await this.run(entry
        ? ['update-index', '--add', '--cacheinfo', `${entry.mode},${entry.sha},${name}`]
        : ['update-index', '--force-remove', '--', name], { env })
    }
  }

  /** Works in an index of its own, so the one of the checkout is as it was when something fails. */
  private async withIndex<T>(job: (env: Record<string, string>) => Promise<T>): Promise<T> {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-sync-'))
    try {
      return await job({ GIT_INDEX_FILE: join(folder, 'index') })
    }
    finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  // ---- the state of the checkout

  /** Whether this folder is synced at all, and whether it is in a state that can be worked with. */
  private async inspect(): Promise<Checkout> {
    // Without `.git` git is not run at all: on a Mac without the developer tools a call of git opens a dialog.
    if (!await exists(join(this.folder, '.git')))
      throw off('no-checkout')
    const places = (await this.run(['rev-parse', '--show-toplevel', '--absolute-git-dir'])).split('\n')
    const [top, gitDir] = places as [string, string]
    if (await realpath(top) !== await realpath(this.folder))
      throw off('no-checkout')
    await this.expectNoOperation(gitDir)
    if ((await this.git(['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim() !== BRANCH)
      throw off('branch')
    const remote = (await this.git(['config', '--get', `branch.${BRANCH}.remote`])).stdout.trim()
    const merge = (await this.git(['config', '--get', `branch.${BRANCH}.merge`])).stdout.trim()
    if (remote === '' || remote === '.' || remote.startsWith('-') || merge !== `refs/heads/${BRANCH}`)
      throw off('upstream')
    return { gitDir, remote }
  }

  private async expectNoOperation(gitDir: string): Promise<void> {
    const has = (name: string): Promise<boolean> => exists(join(gitDir, name))
    if (await has('MERGE_HEAD'))
      throw stopped('merging')
    if (await has('rebase-merge') || await has('rebase-apply'))
      throw stopped('rebasing')
    for (const name of ['CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'sequencer']) {
      if (await has(name))
        throw stopped('unknown-state')
    }
    if (await has('index.lock'))
      throw stopped('busy')
  }

  /** The same checks again, just before files are written: the fetch can take long. */
  private async expectClean(checkout: Checkout): Promise<void> {
    await this.expectNoOperation(checkout.gitDir)
    if ((await this.git(['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim() !== BRANCH)
      throw off('branch')
    if ((await this.run(['ls-files', '-u'])) !== '')
      throw stopped('unknown-state')
  }

  private async readState(gitDir: string): Promise<SyncState> {
    let text: string
    try {
      text = await readFile(join(gitDir, STATE_FILE), 'utf8')
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { holds: [] }
      throw stopped('state-file')
    }
    // A state that cannot be read must not count as empty: the held values of this Mac would be committed.
    try {
      const value = JSON.parse(text) as SyncState
      if (!Array.isArray(value.holds) || !value.holds.every(item => ALL_SYNC_FILES.includes(item.file) && Array.isArray(item.path)))
        throw stopped('state-file')
      return { holds: value.holds, ...(typeof value.lastOk === 'number' ? { lastOk: value.lastOk } : {}) }
    }
    catch {
      throw stopped('state-file')
    }
  }

  private writeState(gitDir: string, state: SyncState): Promise<void> {
    return writeAtomic(join(gitDir, STATE_FILE), JSON.stringify(state), 0o600)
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

  // ---- the two steps that write

  /**
   * Commits the synced files that changed, without the held items. A file that was removed here is not committed
   * as removed: a removal by mistake must not reach the other Macs.
   */
  private async commitLocal({ gitDir }: Checkout): Promise<void> {
    const head = await this.head()
    const tree = await this.tree(head)
    // A run that was broken off can leave the index behind the branch. The changes are in the files anyway.
    const behind = (await this.run(['diff-index', '--cached', '--name-only', '-z', head, '--', ...ALL_SYNC_FILES])).split('\0').filter(Boolean)
    await this.setEntries(new Map(behind.map(name => [name, tree.get(name)])))

    // A file that has only its old name gets a copy under the new one.
    for (const [name, old] of Object.entries(LEGACY_NAMES)) {
      if (!tree.has(name) && await this.read(name) === undefined) {
        const text = await this.read(old)
        if (text !== undefined && loadObject(old, text))
          await writeAtomic(join(this.folder, name), text)
      }
    }

    const state = await this.readState(gitDir)
    const holds: HeldItem[] = []
    const texts = new Map<string, string>()
    for (const name of ALL_SYNC_FILES) {
      const entry = tree.get(name)
      const committed = entry ? await this.blob(entry.sha) : undefined
      const text = await this.read(name)
      const held = state.holds.filter(item => item.file === name)
      if (text === undefined || (held.length === 0 && text === committed)) {
        holds.push(...held)
        continue
      }
      const value = loadObject(name, text)
      if (!value)
        throw stopped('broken-file', name)
      if (held.length === 0) {
        texts.set(name, text)
        continue
      }
      const branch = committed === undefined ? {} : loadObject(name, committed)
      if (!branch)
        throw stopped('broken-remote', name)
      let shared: unknown = value
      for (const item of held) {
        const mine = getAt(value, item.path)
        const theirs = getAt(branch, item.path)
        if (same(mine, theirs))
          continue
        holds.push({ file: name, path: item.path, mine, theirs })
        shared = setAt(shared, item.path, theirs)
      }
      if (!same(shared, branch))
        texts.set(name, render(name, shared))
    }
    await this.writeState(gitDir, { ...state, holds })

    const entries = new Map<string, Entry>()
    for (const [name, text] of texts)
      entries.set(name, { mode: tree.get(name)?.mode ?? '100644', sha: await this.hash(text) })
    if (entries.size === 0)
      return
    const next = await this.withIndex(async (env) => {
      await this.run(['read-tree', head], { env })
      await this.setEntries(entries, env)
      return (await this.run(['write-tree'], { env })).trim()
    })
    const commit = (await this.run(['commit-tree', next, '-p', head, '-m', `同步夏目偏好：${[...entries.keys()].join('、')}`])).trim()
    await this.run(['update-ref', `refs/heads/${BRANCH}`, commit, head])
    await this.setEntries(entries)
  }

  /** Brings the folder to the merge of this branch and the fetched one. It gives the files that it wrote. */
  private async mergeAndApply(checkout: Checkout): Promise<string[]> {
    const head = await this.head()
    const conflicts: HeldItem[] = []
    let merged = head
    if (!await this.isAncestor(FETCHED, head)) {
      const fetched = (await this.run(['rev-parse', '--verify', FETCHED])).trim()
      merged = await this.isAncestor(head, fetched) ? fetched : await this.mergeCommit(head, fetched, conflicts)
    }

    const before = await this.tree(head)
    const after = await this.tree(merged)
    const values = new Map<string, JsonObject>()
    for (const name of ALL_SYNC_FILES) {
      const entry = after.get(name)
      if (!entry)
        continue
      const value = loadObject(name, await this.blob(entry.sha))
      if (!value && entry.sha !== before.get(name)?.sha)
        throw stopped('broken-remote', name)
      values.set(name, value ?? {})
    }

    const state = await this.readState(checkout.gitDir)
    const kept = state.holds.filter(item => !conflicts.some(next => next.file === item.file && overlaps(next.path, item.path)))
    const holds: HeldItem[] = []
    for (const item of [...kept, ...conflicts]) {
      const theirs = getAt(values.get(item.file), item.path)
      if (!same(item.mine, theirs))
        holds.push({ file: item.file, path: item.path, mine: item.mine, theirs })
    }

    // The files that are not synced follow the branch. git refuses the whole step when one of them has a change
    // of its own here that it would overwrite. The synced files are left out of it: they are written below.
    if (merged !== head) {
      await this.git(['update-index', '-q', '--refresh'])
      const others = await this.withIndex(async (env) => {
        await this.run(['read-tree', merged], { env })
        await this.setEntries(new Map(ALL_SYNC_FILES.map(name => [name, before.get(name)])), env)
        return (await this.run(['write-tree'], { env })).trim()
      })
      if ((await this.git(['read-tree', '-m', '-u', head, others])).code !== 0)
        throw stopped('local-changes')
    }

    // Before the files: when the app ends between the two, the held values are known.
    await this.writeState(checkout.gitDir, { ...state, holds })

    const written: string[] = []
    const entries = new Map<string, Entry | undefined>()
    for (const name of ALL_SYNC_FILES) {
      const entry = after.get(name)
      if (entry?.sha === before.get(name)?.sha)
        continue
      entries.set(name, entry)
      const path = join(this.folder, name)
      const now = await this.read(name)
      if (!entry) {
        if (now !== undefined) {
          await rm(path, { force: true })
          written.push(name)
        }
        continue
      }
      const held = holds.filter(item => item.file === name)
      let text = await this.blob(entry.sha)
      if (held.length > 0) {
        let value: unknown = values.get(name)
        for (const item of held)
          value = setAt(value, item.path, item.mine)
        text = render(name, value)
      }
      if (text !== now) {
        await writeAtomic(path, text)
        written.push(name)
      }
    }

    // Last: as long as the branch is not moved, a run that is broken off is done again from the start.
    if (merged !== head) {
      await this.setEntries(entries)
      await this.run(['update-ref', `refs/heads/${BRANCH}`, merged, head])
    }
    return written
  }

  /** The merge commit of two sides that both have commits of their own. No file of the folder is touched. */
  private async mergeCommit(head: string, fetched: string, conflicts: HeldItem[]): Promise<string> {
    const found = await this.git(['merge-base', head, fetched])
    if (found.code !== 0)
      throw stopped('unrelated')
    const base = found.stdout.trim()
    const [before, mine, theirs] = [await this.tree(base), await this.tree(head), await this.tree(fetched)]

    const entries = new Map<string, Entry | undefined>()
    for (const name of ALL_SYNC_FILES) {
      const [b, m, t] = [before.get(name), mine.get(name), theirs.get(name)]
      if (m?.sha === t?.sha || b?.sha === t?.sha) {
        entries.set(name, m)
      }
      else if (b?.sha === m?.sha) {
        entries.set(name, t)
      }
      else if (!m || !t) {
        // A removal against a change: the file stays.
        entries.set(name, m ?? t)
      }
      else {
        // Two Macs that each copied the old name to the new one: the common version is that of the old name.
        const old = LEGACY_NAMES[name]
        const common = b ?? (old === undefined ? undefined : before.get(old))
        const merged = await mergeText(name, common ? await this.blob(common.sha) : '', await this.blob(m.sha), await this.blob(t.sha), this.textual)
        if (merged.conflicts.some(item => item.path.length === 0) || !loadObject(name, merged.text))
          throw stopped('broken-remote', name)
        entries.set(name, { mode: m.mode, sha: await this.hash(merged.text) })
        conflicts.push(...merged.conflicts.map(item => ({ ...item, file: name })))
      }
    }

    const tree = await this.withIndex(async (env) => {
      await this.run(['read-tree', '-i', '-m', '--aggressive', base, head, fetched], { env })
      // The other files that both sides changed are merged by lines.
      const stages = new Map<string, Array<Entry | undefined>>()
      for (const line of (await this.run(['ls-files', '-u', '-z'], { env })).split('\0').filter(Boolean)) {
        const [info, name] = line.split('\t') as [string, string]
        const [mode, sha, stage] = info.split(' ') as [string, string, string]
        const sides = stages.get(name) ?? [undefined, undefined, undefined]
        sides[Number(stage) - 1] = { mode, sha }
        stages.set(name, sides)
      }
      for (const [name, [b, m, t]] of stages) {
        if (ALL_SYNC_FILES.includes(name))
          continue
        if (!b || !m || !t)
          throw stopped('manual', name)
        const texts = [await this.blob(b.sha), await this.blob(m.sha), await this.blob(t.sha)] as const
        // A file that is not text would be changed by the way it is read here.
        const text = texts.some(part => part.includes('\0') || part.includes('�')) ? undefined : await this.textual(...texts)
        if (text === undefined)
          throw stopped('manual', name)
        await this.setEntries(new Map([[name, { mode: m.mode, sha: await this.hash(text) }]]), env)
      }
      await this.setEntries(entries, env)
      return (await this.run(['write-tree'], { env })).trim()
    })
    return (await this.run(['commit-tree', tree, '-p', head, '-p', fetched, '-m', '合并别的 Mac 改的设置'])).trim()
  }
}

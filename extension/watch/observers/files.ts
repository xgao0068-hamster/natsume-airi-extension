/**
 * A download is complete, or a screenshot was taken. The port of `watch/files.lua`.
 *
 * Downloads: only the files of `~/Downloads` itself. A temporary file does not count. It is complete when its
 * size did not change for 2 seconds. Several that end close together become one line. A click on her shows the
 * last one in Finder. A map of osu! (`.osz`) gets a line of its own, and a click imports it.
 *
 * Screenshots: a new screenshot on the desktop or in the folder of the system. A click on her reads its words
 * on this Mac and puts them on the clipboard.
 *
 * The folders are followed by notifications. Only while a file is not complete is its size read each second.
 * No file name and no word of a screenshot is logged.
 */
import type { WatchContext, Watcher } from '../context'
import type { FileFacts, Folders } from '../folders'

import { beatmapLine, isBeatmap, isShot, isTemporary, ocrLine } from '../lines'

export const OSU_LAZER = 'sh.ppy.osu.lazer'
/** A batch is said when nothing new was complete for this long, and at the latest this long after its first. */
export const BATCH_SECONDS = 8
export const BATCH_MAX_SECONDS = 60
/** The line of the downloads waits this long after the line of the maps. */
export const AFTER_MAPS_SECONDS = 6
/** A screenshot that is older than this was only touched. */
export const SHOT_FRESH_SECONDS = 30
export const SHOT_DELAY_SECONDS = 0.8

/** What is known of a file of the downloads. `done`: it was complete, or it was there at the start. */
interface Seen {
  id: string
  done: boolean
  size?: number
  mtime?: number
  sum?: string
}

interface Pending {
  size: number
  /** How many looks in a row found the same size. */
  same: number
  id: string
}

export function createFiles(ctx: WatchContext): Watcher {
  let downloads: string | undefined
  let shotDirs: ReadonlySet<string> = new Set()
  const seen = new Map<string, Seen>()
  const pending = new Map<string, Pending>()
  const shots = new Map<string, string>()
  let batch: string[] = []
  let batchStart = 0
  let cancelBatch: (() => void) | undefined
  let cancelPoll: (() => void) | undefined

  const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)
  const settled = (facts: FileFacts): Seen => ({ id: facts.id, done: true, size: facts.size, mtime: facts.mtime })

  const tell = (paths: readonly string[]): void => {
    const last = paths.at(-1)!
    ctx.say('download', ctx.actRecent('download') ? 'download' : undefined, ctx.lines.downloads(paths.map(nameOf)), {
      click: () => ctx.open(['-R', last]),
    })
  }

  const flush = (): void => {
    cancelBatch = undefined
    const config = ctx.config()
    const maps = config.osuMaps ? batch.filter(isBeatmap) : []
    const paths = batch.filter(path => !maps.includes(path))
    batch = []
    if (maps.length > 0)
      ctx.say('osz', 'readPaper', beatmapLine(maps), { click: () => ctx.open(['-b', OSU_LAZER, ...maps]) })
    if (paths.length === 0 || !config.downloads)
      return
    if (maps.length > 0)
      ctx.time.after(AFTER_MAPS_SECONDS, () => tell(paths))
    else
      tell(paths)
  }

  const finished = (path: string): void => {
    const again = batch.includes(path)
    if (!again)
      batch.push(path)
    if (batch.length === 1 && !again)
      batchStart = ctx.time.now()
    cancelBatch?.()
    cancelBatch = ctx.time.after(Math.max(0.5, Math.min(BATCH_SECONDS, BATCH_MAX_SECONDS - (ctx.time.now() - batchStart))), flush)
  }

  const poll = (): void => {
    cancelPoll = undefined
    for (const [path, state] of [...pending]) {
      const name = nameOf(path)
      const facts = ctx.files.stat(path)
      if (!facts?.file) {
        // It is gone before it was complete: the same name counts anew.
        pending.delete(path)
        seen.delete(name)
        continue
      }
      if (facts.id !== state.id) {
        // Another file took its place: it is waited for from the start.
        state.id = facts.id
        state.size = -1
        state.same = 0
        seen.set(name, { id: facts.id, done: false })
      }
      if (facts.size === state.size && facts.size > 0) {
        state.same += 1
      }
      else {
        state.same = 0
        state.size = facts.size
      }
      if (state.same >= 2) {
        pending.delete(path)
        seen.set(name, { ...settled(facts), sum: ctx.files.digest(path) })
        finished(path)
      }
    }
    if (pending.size > 0)
      cancelPoll = ctx.time.after(1, poll)
  }

  const download = (path: string, name: string): void => {
    if (isTemporary(name))
      return
    const facts = ctx.files.stat(path)
    if (!facts?.file) {
      // Deleted or moved away: the name is forgotten.
      seen.delete(name)
      pending.delete(path)
      return
    }
    const known = seen.get(name)
    if (known && known.id === facts.id) {
      if (!known.done)
        return
      if (facts.size === known.size) {
        if (facts.mtime === known.mtime)
          return
        // The same size and another time: only another content counts.
        const sum = ctx.files.digest(path)
        if (known.sum === undefined || sum === undefined || sum === known.sum) {
          known.mtime = facts.mtime
          known.sum ??= sum
          return
        }
      }
      // It was written over in place: it counts as a new download.
    }
    seen.set(name, { id: facts.id, done: false })
    pending.set(path, { size: -1, same: 0, id: facts.id })
    cancelPoll ??= ctx.time.after(1, poll)
  }

  const read = (path: string): void => {
    ctx.ocr(path, (count) => {
      ctx.log('ocr', count === undefined ? 'failed' : 'ok')
      const words = count ?? 0
      // You clicked for it: it is said without the gate.
      const pose = words === 0 ? 'failure' : ctx.actRecent('copy') ? 'copied' : 'success'
      ctx.reply('ocr', pose, ocrLine(words))
    })
  }

  const screenshot = (path: string, name: string): void => {
    if (!isShot(name))
      return
    const facts = ctx.files.stat(path)
    if (!facts?.file) {
      shots.delete(path)
      return
    }
    if (shots.get(path) === facts.id)
      return
    shots.set(path, facts.id)
    if (ctx.time.now() - Math.max(facts.born, facts.mtime) > SHOT_FRESH_SECONDS || !ctx.config().shots)
      return
    ctx.time.after(SHOT_DELAY_SECONDS, () => {
      // The gesture and the line are apart: a line that may not be said does not take the gesture with it.
      ctx.act('shot', 'screenshot')
      ctx.say('shot', undefined, ctx.lines.shot(), { click: () => read(path) })
    })
  }

  /** What is there at the start is not new. */
  const start = (folders: Folders): void => {
    downloads = folders.downloads
    shotDirs = new Set(folders.shots)
    for (const { dir, names } of folders.listings) {
      for (const name of names) {
        const path = `${dir}/${name}`
        if (dir === downloads) {
          const facts = ctx.files.stat(path)
          seen.set(name, facts ? settled(facts) : { id: '', done: true })
        }
        if (shotDirs.has(dir) && isShot(name)) {
          const facts = ctx.files.stat(path)
          if (facts?.file)
            shots.set(path, facts.id)
        }
      }
    }
  }

  return {
    ready: () => downloads !== undefined,
    sense(fact) {
      if (fact.kind === 'folders') {
        start(fact.folders)
      }
      else if (fact.kind === 'file' && downloads !== undefined) {
        const path = `${fact.dir}/${fact.name}`
        if (fact.dir === downloads)
          download(path, fact.name)
        // The folder of the downloads holds screenshots only when the system puts them there.
        if (shotDirs.has(fact.dir))
          screenshot(path, fact.name)
      }
    },
    stop() {
      cancelBatch?.()
      cancelPoll?.()
    },
  }
}

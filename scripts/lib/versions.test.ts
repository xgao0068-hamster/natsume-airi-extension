import type { Control, Disk, Status } from './versions'

import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { changeBack, changeRunning, fillManifest, MANIFEST_BYTES, placeVersion, PREVIOUS_FILE, versionOf, versions } from './versions'

const ROOT = '/installed/natsume'
const MANIFEST = join(ROOT, 'extension.airi.json')
const FILES = ['main.mjs', 'extension.airi.json', 'natsume-windows', 'release.json']
const PARTS = ['voice', 'listen']

const manifest = (version: string): string => fillManifest(JSON.stringify({ entrypoints: { electron: version === '.' ? './main.mjs' : `./${version}/main.mjs` } }))

/**
 * A file system in memory. From the step `failAt` on, the power is off (nothing is done any more) or the disk
 * is full (nothing that needs room is done). A copy is one step for each file, so it can stop half way.
 */
function fakeDisk(fault?: { failAt: number, kind: 'power' | 'full' }) {
  const files = new Map<string, string>()
  let steps = 0
  let armed = false
  const step = (needsRoom: boolean): void => {
    if (!armed || !fault)
      return
    const now = ++steps
    if (fault.kind === 'power' && now >= fault.failAt)
      throw new Error('power cut')
    if (fault.kind === 'full' && now >= fault.failAt && needsRoom)
      throw new Error('ENOSPC')
  }
  const under = (path: string) => [...files.keys()].filter(name => name === path || name.startsWith(`${path}/`))
  const disk: Disk = {
    read: async (path) => {
      if (fault?.kind === 'power' && armed && steps >= fault.failAt)
        throw new Error('power cut')
      return files.get(path)
    },
    overwrite: async (path, text) => {
      expect(files.get(path)?.length, 'an overwrite keeps the length').toBe(text.length)
      step(true)
      files.set(path, text)
    },
    replace: async (path, text) => {
      step(true)
      files.set(path, text)
    },
    copy: async (from, to) => {
      for (const name of under(from)) {
        step(true)
        files.set(to + name.slice(from.length), files.get(name)!)
      }
    },
    rename: async (from, to) => {
      step(false)
      for (const name of under(from)) {
        files.set(to + name.slice(from.length), files.get(name)!)
        files.delete(name)
      }
    },
    remove: async (path) => {
      step(false)
      for (const name of under(path))
        files.delete(name)
    },
    list: async directory => [...new Set(under(directory).map(name => name.slice(directory.length + 1).split('/')[0]!))],
  }
  const addFiles = (folder: string, commit: string): void => {
    for (const name of FILES)
      files.set(join(folder, name), name === 'release.json' ? JSON.stringify({ commit }) : `${name} of ${commit}`)
    files.set(join(folder, 'extension.airi.json'), JSON.stringify({ entrypoints: { electron: './main.mjs' } }))
  }
  return { disk, files, addFiles, arm: () => armed = true, steps: () => steps }
}

/** The official app and the extension in it. It watches the manifest only of an extension that it loaded. */
function fakeApp(given: ReturnType<typeof fakeDisk>, options: { cannotLoad?: string[], comesUpPartly?: string[], busyLooks?: number } = {}) {
  const events: string[] = []
  let named: string
  let loaded: string | undefined
  let seen: string
  let busy = options.busyLooks ?? 0
  const load = (): void => {
    seen = given.files.get(MANIFEST)!
    named = versionOf(seen)
    loaded = options.cannotLoad?.includes(named) ? undefined : named
  }
  load()
  const control: Control = {
    status: async (): Promise<Status | undefined> => {
      // The old one still answers once after the manifest changed, as with the wait of the official app.
      const answer = loaded && {
        folder: join(ROOT, loaded),
        parts: options.comesUpPartly?.includes(loaded) ? ['voice'] : PARTS,
        speaking: busy > 0,
        dictating: false,
      }
      if (loaded !== undefined && given.files.get(MANIFEST) !== seen)
        load()
      return answer || undefined
    },
    swapping: async () => {
      events.push('swap')
      return true
    },
    restartAiri: async () => {
      events.push('restart')
      load()
    },
    sleep: async () => {
      busy -= 1
    },
  }
  return { control, events, loaded: () => loaded }
}

/** Version `one` runs, `zero` is the one before, and `two` is in its folder. */
async function installed(fault?: { failAt: number, kind: 'power' | 'full' }) {
  const given = fakeDisk(fault)
  given.addFiles('/build/two', 'two')
  given.addFiles(join(ROOT, 'zero'), 'zero')
  given.addFiles(join(ROOT, 'one'), 'one')
  given.files.set(MANIFEST, manifest('one'))
  given.files.set(join(ROOT, PREVIOUS_FILE), manifest('zero'))
  return given
}

/** What the switch does with AIRI open: place the version, then change to it. */
async function upgrade(given: Awaited<ReturnType<typeof installed>>, control: Control, check: () => Promise<void> = async () => {}) {
  await placeVersion(given.disk, ROOT, 'two', '/build/two')
  await changeRunning(given.disk, control, ROOT, 'two', check)
}

/** The manifest reads, and every file of the version that it names is there. */
function expectWhole(given: ReturnType<typeof fakeDisk>): string {
  const version = versionOf(given.files.get(MANIFEST)!)
  for (const name of FILES)
    expect(given.files.has(join(ROOT, version, name)), `${version}/${name}`).toBe(true)
  return version
}

describe('a manifest', () => {
  it('always has the same length, so that one write over it needs no room', () => {
    expect(Buffer.byteLength(manifest('one'))).toBe(MANIFEST_BYTES)
    expect(Buffer.byteLength(manifest('a-much-longer-version-name'))).toBe(MANIFEST_BYTES)
    expect(versionOf(manifest('one'))).toBe('one')
    expect(versionOf('{"entrypoints":{"electron":"./main.mjs"}}')).toBe('.')
  })
})

describe('changing the version while AIRI runs', () => {
  it('names the new one, keeps only the one before, and does not restart', async () => {
    const given = await installed()
    const app = fakeApp(given)

    await upgrade(given, app.control)

    expect(app.loaded()).toBe('two')
    expect(app.events).toEqual(['swap'])
    expect(await versions(given.disk, ROOT)).toEqual({ current: 'two', previous: 'one' })
    expect(await given.disk.list(ROOT)).toEqual(expect.not.arrayContaining(['zero', 'two.tmp']))
  })

  it('waits while she talks', async () => {
    const given = await installed()
    const app = fakeApp(given, { busyLooks: 5 })
    await upgrade(given, app.control)
    expect(app.loaded()).toBe('two')
  })

  it('changes nothing when she does not stop talking', async () => {
    const given = await installed()
    const app = fakeApp(given, { busyLooks: 10_000 })
    await expect(upgrade(given, app.control)).rejects.toThrow('一直在说话')
    expect(app.events).toEqual([])
    expect(expectWhole(given)).toBe('one')
    expect(given.files.has(join(ROOT, 'two', 'main.mjs'))).toBe(false)
  })

  it('changes nothing when the new one cannot be imported', async () => {
    const given = await installed()
    const app = fakeApp(given)
    await expect(upgrade(given, app.control, async () => {
      throw new Error('导入不了')
    })).rejects.toThrow('导入不了')
    expect(app.events).toEqual([])
    expect(expectWhole(given)).toBe('one')
    expect(given.files.has(join(ROOT, 'two', 'main.mjs'))).toBe(false)
  })

  it('changes nothing when the version that runs does not take the message', async () => {
    const given = await installed()
    const app = fakeApp(given)
    app.control.swapping = async () => false
    await expect(upgrade(given, app.control)).rejects.toThrow('没有收下换版消息')
    expect(expectWhole(given)).toBe('one')
  })

  it('writes the old manifest back when the new one comes up only partly, without a restart', async () => {
    const given = await installed()
    const app = fakeApp(given, { comesUpPartly: ['two'] })

    await expect(upgrade(given, app.control)).rejects.toThrow('清单已经改回上一版，她回来了')

    expect(app.loaded()).toBe('one')
    expect(app.events).toEqual(['swap', 'swap'])
    expect(await versions(given.disk, ROOT)).toEqual({ current: 'one', previous: 'zero' })
    expect(given.files.has(join(ROOT, 'two', 'main.mjs'))).toBe(false)
  })

  it('also restarts AIRI, once, when the new one cannot be loaded at all', async () => {
    const given = await installed()
    const app = fakeApp(given, { cannotLoad: ['two'] })

    await expect(upgrade(given, app.control)).rejects.toThrow('重开了一次 AIRI，上一版回来了')

    expect(app.loaded()).toBe('one')
    expect(app.events.filter(event => event === 'restart')).toHaveLength(1)
    expect(expectWhole(given)).toBe('one')
  })

  it('goes back to the one before, and forth again', async () => {
    const given = await installed()
    const app = fakeApp(given)
    await changeBack(given.disk, app.control, ROOT)
    expect([app.loaded(), await versions(given.disk, ROOT)]).toEqual(['zero', { current: 'zero', previous: 'one' }])
    await changeBack(given.disk, undefined, ROOT)
    expect(await versions(given.disk, ROOT)).toEqual({ current: 'one', previous: 'zero' })
  })

  it.each(['power', 'full'] as const)('leaves a whole version at every step where the %s fails', async (kind) => {
    const count = await (async () => {
      const given = await installed({ failAt: Number.MAX_SAFE_INTEGER, kind })
      const app = fakeApp(given)
      given.arm()
      await upgrade(given, app.control)
      return given.steps()
    })()
    expect(count).toBeGreaterThan(FILES.length)

    for (let failAt = 1; failAt <= count; failAt++) {
      const given = await installed({ failAt, kind })
      const app = fakeApp(given)
      given.arm()
      await upgrade(given, app.control).catch(() => {})
      // The next start of AIRI loads what the manifest names.
      expect(['one', 'two'], `step ${failAt}`).toContain(expectWhole(given))
    }
  })

  it.each(['power', 'full'] as const)('can run again after the %s failed', async (kind) => {
    for (let failAt = 1; failAt <= 10; failAt++) {
      const broken = await installed({ failAt, kind })
      broken.arm()
      await upgrade(broken, fakeApp(broken).control).catch(() => {})
      const given = fakeDisk()
      for (const [name, text] of broken.files)
        given.files.set(name, text)
      const app = fakeApp(given)
      if (expectWhole(given) === 'one')
        await upgrade(given as Awaited<ReturnType<typeof installed>>, app.control)
      expect(expectWhole(given), `step ${failAt}`).toBe('two')
    }
  })
})

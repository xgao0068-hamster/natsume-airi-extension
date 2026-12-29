import type { LockFs } from './lock'

import { randomUUID } from 'node:crypto'
import { fstatSync } from 'node:fs'
import * as disk from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { acquireLock } from './lock'
import { nodeLockFs, processIsAlive } from './lock-node'
import { ManualClock } from './test-support'

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return { ...actual, fstatSync: vi.fn(actual.fstatSync) }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof disk>()
  return { ...actual, readFile: vi.fn(actual.readFile), rename: vi.fn(actual.rename), unlink: vi.fn(actual.unlink), open: vi.fn(actual.open) }
})

let folder: string
let path: string
beforeEach(async () => {
  folder = await disk.mkdtemp(join(tmpdir(), 'ask-test-'))
  path = join(folder, 'ask.lock')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await disk.rm(folder, { recursive: true, force: true })
})

function take(pid: number, fs: LockFs = nodeLockFs, isAlive = (_pid: number) => true) {
  return acquireLock({ path, fs, pid, isAlive, clock: new ManualClock(), waitMs: 0 })
}

function latch() {
  let signal!: () => void
  const wait = new Promise<void>((resolve) => { signal = resolve })
  return { signal, wait }
}

it('leaves a legacy writer alone between exclusive open and write', async () => {
  const writer = await disk.open(path, 'wx', 0o600)
  try {
    await expect(take(2)).rejects.toMatchObject({ code: 'busy' })
    await writer.writeFile(JSON.stringify({ pid: 1, nonce: 'old', at: 0 }))
  }
  finally {
    await writer.close()
  }
  await expect(take(2)).rejects.toMatchObject({ code: 'busy' })
  const release = await take(2, nodeLockFs, pid => pid !== 1)
  await release()
  expect(await disk.readdir(folder)).toEqual([])
})

it('protects a published turn before its creator resumes in the same process', async () => {
  const published = latch()
  const resume = latch()
  const first = take(1, {
    ...nodeLockFs,
    async createExclusive(...args) {
      const created = await nodeLockFs.createExclusive(...args)
      published.signal()
      await resume.wait
      return created
    },
  })
  await published.wait
  try {
    await expect(take(1)).rejects.toMatchObject({ code: 'busy' })
  }
  finally {
    resume.signal()
    await (await first)()
  }
  expect(await disk.readdir(folder)).toEqual([])
})

it.each(['directory', 'legacy'])('two reclaimers cannot both replace the same dead owner (%s)', async (format) => {
  const lateRelease = format === 'directory' ? await take(1) : undefined
  if (format === 'legacy')
    await disk.writeFile(path, JSON.stringify({ pid: 1, at: 0, nonce: 'old' }))
  const observed = latch()
  const resume = latch()
  const alive = (pid: number) => pid !== 1
  const slow = take(2, {
    ...nodeLockFs,
    async remove(...args) {
      observed.signal()
      await resume.wait
      await nodeLockFs.remove(...args)
    },
  }, alive)
  await observed.wait
  const winner = await take(3, nodeLockFs, alive)
  resume.signal()
  await expect(slow).rejects.toMatchObject({ code: 'busy' })
  await lateRelease?.()
  await lateRelease?.()
  await expect(take(4)).rejects.toMatchObject({ code: 'busy' })
  await winner()
  expect(await disk.readdir(folder)).toEqual([])
})

it('keeps the same process queued while release is paused before removal', async () => {
  const observed = latch()
  const resume = latch()
  const release = await take(1, {
    ...nodeLockFs,
    async remove(...args) {
      observed.signal()
      await resume.wait
      await nodeLockFs.remove(...args)
    },
  })
  const releasing = release()
  await observed.wait
  try {
    await expect(take(1)).rejects.toMatchObject({ code: 'busy' })
  }
  finally {
    resume.signal()
    await releasing
  }
  const next = await take(1)
  await release()
  await expect(take(2)).rejects.toMatchObject({ code: 'busy' })
  await next()
  expect(await disk.readdir(folder)).toEqual([])
})

it('publishes a complete private marker and loses safely to another publisher', async () => {
  const prepared = latch()
  const resume = latch()
  const actual = await vi.importActual<typeof disk>('node:fs/promises')
  vi.mocked(disk.rename).mockImplementationOnce(actual.rename).mockImplementationOnce(async (from, to) => {
    prepared.signal()
    await resume.wait
    await actual.rename(from, to)
  })
  const first = take(process.pid)
  await prepared.wait
  const winner = await take(process.pid)
  resume.signal()
  await expect(first).rejects.toMatchObject({ code: 'busy' })
  expect(await disk.readdir(folder)).toEqual(['ask.lock'])
  const names = await disk.readdir(path)
  expect(names).toHaveLength(1)
  expect(names[0]).toMatch(/^\d+-[a-f0-9-]{36}\.\d+$/)
  expect((await disk.stat(path)).mode & 0o777).toBe(0o700)
  const file = await disk.stat(join(path, names[0]!))
  expect(file.mode & 0o777).toBe(0o600)
  expect(file.size).toBe(0)
  await winner()
  expect(await disk.readdir(folder)).toEqual([])
})

it('cleans up a failed marker creation and abandoned stages before the next turn', async () => {
  vi.mocked(disk.open).mockRejectedValueOnce(Object.assign(new Error('full'), { code: 'ENOSPC' }))
  await expect(take(1)).rejects.toMatchObject({ code: 'ENOSPC' })
  expect(await disk.readdir(folder)).toEqual([])

  const abandoned = '123-00000000-0000-4000-8000-000000000000'
  const pending = `${path}.pending-${abandoned}`
  await disk.mkdir(pending)
  await disk.writeFile(join(pending, abandoned), '')
  await disk.mkdir(path) // The previous release stopped between unlink and rmdir.
  vi.spyOn(process, 'kill').mockImplementationOnce(() => {
    throw Object.assign(new Error('gone'), { code: 'ESRCH' })
  })
  const release = await take(1)
  await release()
  expect(await disk.readdir(folder)).toEqual([])
})

it('never treats unreadable or malformed data as proof of a dead process', async () => {
  await disk.writeFile(path, 'broken')
  await expect(take(1)).rejects.toMatchObject({ code: 'busy' })
  vi.mocked(disk.readFile).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
  await expect(take(1)).rejects.toMatchObject({ code: 'busy' })
  expect(await disk.readFile(path, 'utf8')).toBe('broken')

  await disk.writeFile(path, JSON.stringify({ pid: 2, at: 0, nonce: 'old' }))
  vi.spyOn(process, 'kill').mockImplementationOnce(() => {
    throw Object.assign(new Error('denied'), { code: 'EPERM' })
  })
  await expect(take(1, nodeLockFs, processIsAlive)).rejects.toMatchObject({ code: 'busy' })
})

it('reclaims a reused descriptor without closing the unrelated file', async () => {
  const other = await disk.open(join(folder, 'other'), 'wx', 0o600)
  try {
    const original = await other.stat({ bigint: true })
    await disk.mkdir(path)
    const name = `${process.pid}-${randomUUID()}.${other.fd}`
    await disk.writeFile(join(path, name), '')
    for (const code of ['EPERM', 'EIO']) {
      vi.mocked(fstatSync).mockImplementationOnce(() => {
        throw Object.assign(new Error('inconclusive'), { code })
      })
      await expect(take(process.pid)).rejects.toMatchObject({ code: 'busy' })
    }
    const release = await take(process.pid)
    await release()
    expect((await other.stat({ bigint: true })).ino).toBe(original.ino)
    expect(await disk.readdir(folder)).toEqual(['other'])
  }
  finally {
    await other.close()
  }
})

it('does not probe another process or guess about a legacy marker', async () => {
  await disk.mkdir(path)
  for (const name of [`${process.pid + 1}-${randomUUID()}.5`, `${process.pid}-${randomUUID()}`, 'bad']) {
    await disk.writeFile(join(path, name), '')
    vi.mocked(fstatSync).mockClear()
    await expect(take(process.pid)).rejects.toMatchObject({ code: 'busy' })
    expect(fstatSync).not.toHaveBeenCalled()
    await disk.unlink(join(path, name))
  }
})

it('closes the handle on a failed release and recovers without a second close', async () => {
  const release = await take(process.pid)
  const opened = await vi.mocked(disk.open).mock.results.at(-1)!.value
  const close = vi.spyOn(opened, 'close')
  vi.mocked(disk.unlink).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
  await expect(release()).rejects.toMatchObject({ code: 'EACCES' })
  expect(opened.fd).toBe(-1)
  const next = await take(process.pid)
  await expect(release()).rejects.toMatchObject({ code: 'EACCES' })
  expect(close).toHaveBeenCalledOnce()
  await expect(take(process.pid)).rejects.toMatchObject({ code: 'busy' })
  await next()
  expect(await disk.readdir(folder)).toEqual([])
})

it('disposes of an interrupted private stage, including a lost opening race', async () => {
  const prepared = latch()
  const resume = latch()
  const actual = await vi.importActual<typeof disk>('node:fs/promises')
  vi.mocked(disk.rename).mockImplementationOnce(async (from, to) => {
    prepared.signal()
    await resume.wait
    await actual.rename(from, to)
  })
  const slow = take(process.pid)
  await prepared.wait
  const handle = await vi.mocked(disk.open).mock.results.at(-1)!.value
  const winner = await take(process.pid)
  resume.signal()
  await expect(slow).rejects.toMatchObject({ code: 'busy' })
  expect(handle.fd).toBe(-1)
  await winner()
  expect(await disk.readdir(folder)).toEqual([])
})

it('never retries the raw descriptor after close reports an error', async () => {
  const release = await take(process.pid)
  const handle = await vi.mocked(disk.open).mock.results.at(-1)!.value
  const close = handle.close.bind(handle)
  const attempt = vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
    await close()
    throw new Error('close failed')
  })
  await expect(release()).rejects.toThrow('close failed')
  const next = await take(process.pid)
  await expect(release()).rejects.toThrow('close failed')
  expect(attempt).toHaveBeenCalledOnce()
  expect(handle.fd).toBe(-1)
  await expect(take(process.pid)).rejects.toMatchObject({ code: 'busy' })
  await next()
  expect(await disk.readdir(folder)).toEqual([])
})

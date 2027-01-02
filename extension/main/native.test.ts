import { chmod, mkdir, mkdtemp, readdir, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { nativeFolder } from '../shared/native'
import { placeNative } from './native'

const made: string[] = []

afterEach(async () => {
  for (const directory of made.splice(0))
    await rm(directory, { recursive: true, force: true })
})

/** `natsume/<version>/` with a program, a framework with a link, and a script. */
async function installed(): Promise<{ root: string, version: (name: string, text: string) => Promise<string> }> {
  const work = await mkdtemp(join(tmpdir(), 'natsume-test-'))
  made.push(work)
  const root = join(work, 'natsume')
  const version = async (name: string, text: string): Promise<string> => {
    const folder = join(root, name)
    await mkdir(join(folder, 'whisper.framework', 'Versions', 'A'), { recursive: true })
    await writeFile(join(folder, 'natsume-keys'), text)
    await chmod(join(folder, 'natsume-keys'), 0o755)
    await writeFile(join(folder, 'whisper.framework', 'Versions', 'A', 'whisper'), 'same library')
    await symlink('A', join(folder, 'whisper.framework', 'Versions', 'Current'))
    await writeFile(join(folder, 'main.mjs'), text)
    return folder
  }
  return { root, version }
}

describe('the native programs of an installed version', () => {
  it('are in the fixed folder beside the versions, and beside the script in a build folder', () => {
    expect(nativeFolder('/x/extensions/v1/natsume/abc')).toBe('/x/extensions/v1/natsume/native')
    expect(nativeFolder('/x/dist/natsume')).toBe('/x/dist/natsume')
    expect(nativeFolder('/x/extensions/v1/natsume')).toBe('/x/extensions/v1/natsume')
  })

  it('are put there by the version that starts, and only those that changed', async () => {
    const f = await installed()
    const placed = join(f.root, 'native', 'natsume-keys')
    const library = join(f.root, 'native', 'whisper.framework', 'Versions', 'A', 'whisper')

    const one = await f.version('one', 'first')
    await placeNative(one)
    expect(await readFile(placed, 'utf8')).toBe('first')
    expect((await stat(placed)).mode & 0o111).toBe(0o111)
    expect(await readlink(join(f.root, 'native', 'whisper.framework', 'Versions', 'Current'))).toBe('A')
    expect((await readdir(join(f.root, 'native'))).sort()).toEqual(['natsume-keys', 'whisper.framework'])
    const untouched = (await stat(library)).ino

    const two = await f.version('two', 'second')
    await placeNative(two)
    expect(await readFile(placed, 'utf8')).toBe('second')
    expect((await stat(library)).ino).toBe(untouched)

    // After a rollback, or a power cut, the version that starts has its own again.
    await placeNative(one)
    expect(await readFile(placed, 'utf8')).toBe('first')
  })

  it('stay where they are in a build folder', async () => {
    const f = await installed()
    const folder = await f.version('one', 'first')
    const build = join(f.root, '..', 'dist')
    await mkdir(build)
    await placeNative(build)
    expect(await readdir(f.root)).toEqual(['one'])
    expect(folder).toContain('one')
  })
})

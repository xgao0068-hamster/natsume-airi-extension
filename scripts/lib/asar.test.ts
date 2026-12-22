import { join } from 'node:path'

import asar from '@electron/asar'
import { describe, expect, it } from 'vitest'

import { readAsar, readAsarFile } from './asar'
import { tempDir, writeText } from './test-support'

/** Builds an archive with the official packer, so the reader is checked against the real format. */
async function makeArchive(options: { unpack?: string } = {}) {
  const work = await tempDir()
  const source = join(work, 'source')
  const big = Buffer.alloc(300_000, 'abcdefghij')
  await writeText(join(source, 'package.json'), '{"name":"fixture"}')
  await writeText(join(source, 'out', 'renderer', 'assets', 'big.bin'), big)
  await writeText(join(source, 'out', 'renderer', 'assets', 'tool.min.js'), 'console.log("unpacked candidate")')
  await writeText(join(source, 'empty.txt'), '')
  const archivePath = join(work, 'app.asar')
  await asar.createPackageWithOptions(source, archivePath, options)
  return { archivePath, big }
}

describe('the asar reader', () => {
  it('lists the files of an archive that the official packer wrote', async () => {
    const { archivePath } = await makeArchive()
    const archive = await readAsar(archivePath)
    expect(archive.files.map(file => file.path).sort()).toEqual([
      'empty.txt',
      'out/renderer/assets/big.bin',
      'out/renderer/assets/tool.min.js',
      'package.json',
    ])
  })

  it('reads the same bytes as the official extractor', async () => {
    const { archivePath, big } = await makeArchive()
    const archive = await readAsar(archivePath)
    for (const file of archive.files) {
      const mine = await readAsarFile(archive, file, 1_000_000)
      expect(mine.equals(asar.extractFile(archivePath, file.path)), file.path).toBe(true)
    }
    const bigFile = archive.files.find(file => file.path.endsWith('big.bin'))
    expect(bigFile && (await readAsarFile(archive, bigFile, 1_000_000)).equals(big)).toBe(true)
  })

  it('reads a file that the packer left unpacked from the unpacked directory', async () => {
    const { archivePath } = await makeArchive({ unpack: '*.min.js' })
    const archive = await readAsar(archivePath)
    const file = archive.files.find(item => item.path.endsWith('tool.min.js'))
    expect(file?.unpacked).toBe(true)
    expect(file && (await readAsarFile(archive, file, 1000)).toString()).toBe('console.log("unpacked candidate")')
  })

  it('refuses a file over the size limit and a file that is not an archive', async () => {
    const { archivePath } = await makeArchive()
    const archive = await readAsar(archivePath)
    const bigFile = archive.files.find(file => file.path.endsWith('big.bin'))
    expect(bigFile).toBeDefined()
    await expect(readAsarFile(archive, bigFile!, 1000)).rejects.toThrow()

    const notArchive = join(await tempDir(), 'plain.bin')
    await writeText(notArchive, Buffer.alloc(64, 7))
    await expect(readAsar(notArchive)).rejects.toThrow()
  })
})

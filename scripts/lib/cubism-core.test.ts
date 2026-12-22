import { createHash } from 'node:crypto'
import { join } from 'node:path'

import asar from '@electron/asar'
import { describe, expect, it } from 'vitest'

import { locateCubismCore } from './cubism-core'
import { fakeCore, tempDir, writeText } from './test-support'

async function makeApp(): Promise<{ app: string, resources: string, work: string }> {
  const work = await tempDir()
  const app = join(work, 'AIRI.app')
  const resources = join(app, 'Contents', 'Resources')
  await writeText(join(resources, 'placeholder.txt'), 'x')
  return { app, resources, work }
}

describe('the Cubism Core lookup', () => {
  it('finds a plain file in the resources folder', async () => {
    const { app, resources } = await makeApp()
    const core = fakeCore()
    await writeText(join(resources, 'assets', 'live2dcubismcore.min.js'), core)
    const result = await locateCubismCore(app)
    expect(result.found).toBe(true)
    if (result.found) {
      expect(result.bytes.equals(core)).toBe(true)
      expect(result.sha256).toBe(createHash('sha256').update(core).digest('hex'))
      expect(result.origin).toBe(join('Contents', 'Resources', 'assets', 'live2dcubismcore.min.js'))
    }
  })

  it('finds a file inside an asar archive', async () => {
    const { app, resources, work } = await makeApp()
    const core = fakeCore()
    const source = join(work, 'source')
    await writeText(join(source, 'out', 'renderer', 'js', 'live2dcubismcore.min.js'), core)
    await writeText(join(source, 'package.json'), '{}')
    await asar.createPackage(source, join(resources, 'app.asar'))
    const result = await locateCubismCore(app)
    expect(result.found).toBe(true)
    if (result.found) {
      expect(result.bytes.equals(core)).toBe(true)
      expect(result.origin).toContain('app.asar!/out/renderer/js/live2dcubismcore.min.js')
    }
  })

  it('finds a file that the packer left in the unpacked folder', async () => {
    const { app, resources, work } = await makeApp()
    const core = fakeCore()
    const source = join(work, 'source')
    await writeText(join(source, 'js', 'live2dcubismcore.min.js'), core)
    await asar.createPackageWithOptions(source, join(resources, 'app.asar'), { unpack: '*.min.js' })
    const result = await locateCubismCore(app)
    expect(result.found && result.bytes.equals(core)).toBe(true)
  })

  it('skips a file with the right name that is not the Core', async () => {
    const { app, resources } = await makeApp()
    await writeText(join(resources, 'live2dcubismcore.min.js'), 'not the library')
    await writeText(join(resources, 'other', 'live2dcubismcore.js'), Buffer.alloc(20_000, 'a'))
    const result = await locateCubismCore(app)
    expect(result).toMatchObject({ found: false, reason: 'no-valid-file' })
    expect(!result.found && result.searched.length).toBe(2)
  })

  it('says that nothing was found, and where it looked', async () => {
    const { app, resources, work } = await makeApp()
    const source = join(work, 'source')
    await writeText(join(source, 'index.js'), 'x')
    await asar.createPackage(source, join(resources, 'app.asar'))
    const result = await locateCubismCore(app)
    expect(result).toMatchObject({ found: false, reason: 'no-file' })
    expect(!result.found && result.searched).toEqual([join('Contents', 'Resources', 'app.asar')])
  })

  it('says that the app is missing', async () => {
    const result = await locateCubismCore(join(await tempDir(), 'Missing.app'))
    expect(result).toEqual({ found: false, reason: 'app-not-found', searched: [] })
  })
})

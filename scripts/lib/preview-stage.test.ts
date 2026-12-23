import type { AddressInfo } from 'node:net'

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { createPreviewServer, modelFile, previewStagePage } from './preview-stage'
import { tempDir, writeText } from './test-support'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const servers: Array<ReturnType<typeof createPreviewServer>> = []

afterEach(() => {
  for (const server of servers.splice(0))
    server.close()
})

async function serve(): Promise<string> {
  const work = await tempDir()
  await writeText(join(work, 'stage.js'), 'stage')
  await writeText(join(work, 'preview.js'), 'preview')
  const server = createPreviewServer({ repoRoot, stageScript: join(work, 'stage.js'), previewScript: join(work, 'preview.js'), core: Buffer.from('core') })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

describe('the offline preview of the stage', () => {
  it('puts the stand-in of the preload script before the other scripts of the page', async () => {
    const page = previewStagePage(await readFile(join(repoRoot, 'extension', 'stage', 'index.html'), 'utf8'))
    expect(page.indexOf('bridge.js')).toBeGreaterThan(0)
    expect(page.indexOf('bridge.js')).toBeLessThan(page.indexOf('live2dcubismcore'))
  })

  it('serves the page, the scripts, the models, and the Core from memory', async () => {
    const base = await serve()
    const text = async (path: string) => (await fetch(`${base}${path}`)).text()
    expect(await text('/')).toContain('/stage/index.html')
    expect(await text('/preview.js')).toBe('preview')
    expect(await text('/stage/stage.js')).toBe('stage')
    expect(await text('/vendor/live2dcubismcore.min.js')).toBe('core')
    expect((await fetch(`${base}/stage/models/natsume/pose-anchors.json`)).headers.get('content-type')).toContain('application/json')
    expect((await fetch(`${base}/package.json`)).status).toBe(404)
  })

  it('gives no file outside the models folder', () => {
    expect(modelFile(repoRoot, 'natsume/pose-anchors.json')).toBeDefined()
    expect(modelFile(repoRoot, '../../../package.json')).toBeUndefined()
    expect(modelFile(repoRoot, '..')).toBeUndefined()
  })
})

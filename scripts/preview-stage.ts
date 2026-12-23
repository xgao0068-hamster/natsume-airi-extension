/**
 * A tool for development: the stage page on its own, without AIRI, to look at every face and action and
 * to record them. It is not part of the extension.
 *
 *   npm run preview:stage
 *   npm run preview:stage -- --app <AIRI.app> --port 4173
 *
 * The Cubism Core comes from the installed official app. Open the printed address in a browser.
 */

import { mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { build } from 'esbuild'

import { buildStageScript } from './lib/build'
import { locateCubismCore } from './lib/cubism-core'
import { createPreviewServer } from './lib/preview-stage'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { app: { type: 'string' }, port: { type: 'string' } } })
  const app = resolve((values.app ?? '/Applications/AIRI.app').replace(/^~(?=\/)/, homedir()))
  const core = await locateCubismCore(app)
  if (!core.found)
    throw new Error(`在 ${app} 里没有找到 Live2D Cubism Core。用 --app 指定已安装的 AIRI.app。`)

  const work = await mkdtemp(join(tmpdir(), 'natsume-preview-'))
  const stageScript = join(work, 'stage.js')
  const previewScript = join(work, 'preview.js')
  await buildStageScript(repoRoot, stageScript)
  await build({
    entryPoints: [join(repoRoot, 'extension', 'stage', 'preview', 'page.ts')],
    outfile: previewScript,
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    absWorkingDir: repoRoot,
    nodePaths: [join(repoRoot, 'node_modules')],
    logLevel: 'silent',
  })

  const server = createPreviewServer({ repoRoot, stageScript, previewScript, core: core.bytes })
  server.listen(Number(values.port ?? 4173), '127.0.0.1', () => {
    const address = server.address()
    console.info(`预览页：http://127.0.0.1:${typeof address === 'object' && address ? address.port : ''}/ （按 Ctrl+C 结束）`)
  })
  process.once('SIGINT', () => {
    server.close()
    void rm(work, { recursive: true, force: true }).then(() => process.exit(0))
  })
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})

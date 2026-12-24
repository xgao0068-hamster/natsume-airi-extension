/**
 * What the stage costs, off line: it opens the stage page alone in Electron, in a window like hers, and
 * measures its renderer while she only breathes and while she passes her usual time (`lib/usual-time.ts`),
 * with the account of the stage for each. It is done within 45 seconds. It needs the installed official app
 * for the Cubism Core. It is a tool for development and no part of the extension.
 *
 *   npm run measure:stage
 *   npm run measure:stage -- --seconds 30 --scale 0.6 --app <AIRI.app>
 *   npm run measure:stage -- --repo <another checkout>     (the stage of an older version, to compare)
 *   npm run measure:stage -- --rest-fps 24                 (another rate while she only breathes: 30, 24, or 20)
 *
 * The window goes to the main display, so the numbers are those of its refresh rate.
 */

import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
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
/** The time of one part when none is given, and the most: the stage counts no longer in one go. */
const SECONDS = 15
const MOST_SECONDS = 30
/** All that is not measuring: the build, the start of Electron, the load of the models, and the settling. */
const OTHER_SECONDS = 15

async function main(): Promise<void> {
  const startedAt = performance.now()
  const { values } = parseArgs({ options: { app: { type: 'string' }, repo: { type: 'string' }, seconds: { type: 'string' }, scale: { type: 'string' }, 'rest-fps': { type: 'string' } } })
  const expand = (path: string): string => resolve(path.replace(/^~(?=\/)/, homedir()))
  const app = expand(values.app ?? '/Applications/AIRI.app')
  const target = values.repo ? expand(values.repo) : repoRoot
  const core = await locateCubismCore(app)
  if (!core.found)
    throw new Error(`在 ${app} 里没有找到 Live2D Cubism Core。用 --app 指定已安装的 AIRI.app。`)

  const work = await mkdtemp(join(tmpdir(), 'natsume-measure-'))
  try {
    const stageScript = join(work, 'stage.js')
    const mainScript = join(work, 'main.cjs')
    // The other checkout takes the packages of this one.
    await buildStageScript(target, stageScript, join(repoRoot, 'node_modules'))
    await build({
      entryPoints: [join(repoRoot, 'scripts', 'lib', 'measure-main.ts')],
      outfile: mainScript,
      bundle: true,
      format: 'cjs',
      platform: 'node',
      external: ['electron'],
      absWorkingDir: repoRoot,
      logLevel: 'silent',
    })
    const server = createPreviewServer({ repoRoot: target, stageScript, previewScript: '', core: core.bytes })
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    try {
      // The package of Electron gives the path of its program.
      const electron = createRequire(import.meta.url)('electron') as string
      const seconds = Math.max(1, Math.min(MOST_SECONDS, Number(values.seconds ?? SECONDS) || SECONDS))
      // The end comes at this time, whatever hangs: Electron stops itself first, and is killed if it does not.
      const leftMs = (2 * seconds + OTHER_SECONDS) * 1000 - (performance.now() - startedAt)
      const options = JSON.stringify({ url: `http://127.0.0.1:${port}/stage/index.html`, seconds, scale: Number(values.scale ?? 0.6), budgetMs: leftMs - 1000, restFps: values['rest-fps'] === undefined ? undefined : Number(values['rest-fps']) })
      const child = spawn(electron, [mainScript, options], { stdio: 'inherit' })
      const kill = setTimeout(() => child.kill('SIGKILL'), leftMs)
      process.exitCode = await new Promise<number>(done => child.on('exit', code => done(code ?? 1)))
      clearTimeout(kill)
    }
    finally {
      server.closeAllConnections()
      server.close()
    }
  }
  finally {
    await rm(work, { recursive: true, force: true })
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})

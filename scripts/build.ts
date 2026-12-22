import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import { buildExtension } from './lib/build'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

try {
  const report = await buildExtension({ repoRoot, outDir: join(repoRoot, 'dist', 'natsume') })
  console.info(`构建完成：${report.outDir}（${report.manifest.id} ${report.manifest.version}）`)
}
catch (error) {
  console.error(`构建失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}

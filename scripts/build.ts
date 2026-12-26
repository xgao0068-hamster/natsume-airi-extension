import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { buildExtension } from './lib/build'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

try {
  const { values } = parseArgs({ options: { 'without-speech': { type: 'boolean' } } })
  const report = await buildExtension({
    repoRoot, outDir: join(repoRoot, 'dist', 'natsume'), withoutSpeech: values['without-speech'],
  })
  if (values['without-speech'])
    console.warn('已选择无语音构建，此包不支持听写。')
  console.info(`构建完成：${report.outDir}（${report.manifest.id} ${report.manifest.version}）`)
}
catch (error) {
  console.error(`构建失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}

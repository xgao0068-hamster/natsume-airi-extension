import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { expandHome } from './lib/fs-util'
import { InstallError, installExtension, uninstallExtension } from './lib/install'
import type { CoreMode, InstallReport } from './lib/install'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const usage = `用法：
  npm run install:extension -- [选项]     安装并启用夏目扩展
  npm run uninstall:extension -- [选项]   卸载，只删自己的文件和自己的设置

选项：
  --user-data <目录>      AIRI 的用户数据目录。默认 ~/Library/Application Support/ai.moeru.airi
  --create-user-data      用户数据目录不存在时创建它（装进新的隔离目录时用）
  --source <目录>         构建产物目录，只用于安装。默认 dist/natsume
  --app <AIRI.app>        已安装的官方应用，只用于安装。默认 /Applications/AIRI.app
  --skip-core             不去官方应用里取 Live2D Cubism Core
  --require-core          取不到 Cubism Core 就算失败（默认只提示）
  -h, --help              显示这段说明

AIRI 开着时脚本会拒绝修改。先在菜单栏退出 AIRI。`

function describeCore(core: InstallReport['core']): string {
  switch (core.status) {
    case 'installed': return `已从官方应用取到 Cubism Core（${core.origin}）`
    case 'skipped': return '没有取 Cubism Core（--skip-core）'
    case 'not-found': return '没有取到 Cubism Core（见上面的提示）'
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'user-data': { type: 'string' },
      'create-user-data': { type: 'boolean' },
      'source': { type: 'string' },
      'app': { type: 'string' },
      'skip-core': { type: 'boolean' },
      'require-core': { type: 'boolean' },
      'help': { type: 'boolean', short: 'h' },
    },
  })
  const command = positionals[0]
  if (values.help || (command !== 'install' && command !== 'uninstall') || positionals.length > 1) {
    console.info(usage)
    return values.help ? 0 : 2
  }
  if (values['skip-core'] && values['require-core']) {
    console.error('--skip-core 和 --require-core 不能同时用。')
    return 2
  }

  const home = homedir()
  const userData = resolve(expandHome(values['user-data'] ?? join(home, 'Library', 'Application Support', 'ai.moeru.airi'), home))
  const log = {
    info: (message: string) => console.info(message),
    warn: (message: string) => console.warn(`注意：${message}`),
  }

  if (command === 'uninstall') {
    const report = await uninstallExtension({ userData, log })
    if (!report.removedFiles && !report.configChanged)
      console.info('没有找到夏目扩展，什么都没有改。')
    else
      console.info(`已卸载：${report.removedFiles ? '文件已删除' : '没有文件要删'}，${report.configChanged ? '启用状态已清除' : '启用状态里本来就没有它'}。`)
    return 0
  }

  const coreMode: CoreMode = values['skip-core'] ? 'skip' : values['require-core'] ? 'require' : 'try'
  const report = await installExtension({
    userData,
    sourceDir: resolve(expandHome(values.source ?? join(repoRoot, 'dist', 'natsume'), home)),
    appBundle: resolve(expandHome(values.app ?? '/Applications/AIRI.app', home)),
    coreMode,
    createUserData: values['create-user-data'] ?? false,
    log,
  })
  console.info(`已安装并启用 ${report.extensionId} ${report.version}${report.replacedPrevious ? '（替换了旧版本）' : ''}。`)
  console.info(`位置：${report.installPath}`)
  console.info(describeCore(report.core))
  console.info('现在可以打开 AIRI。')
  return 0
}

try {
  process.exitCode = await main()
}
catch (error) {
  if (error instanceof InstallError)
    console.error(`失败：${error.message}`)
  else
    console.error(`失败：${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
}

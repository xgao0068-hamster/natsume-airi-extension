import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process, { env } from 'node:process'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { expandHome } from './lib/fs-util'
import { InstallError, installExtension, uninstallExtension } from './lib/install'
import type { CoreMode, InstallReport } from './lib/install'
import { prepareRelease, releaseStatus, restartRelease, rollbackRelease, switchRelease } from './lib/release'
import type { SwitchChoice } from './lib/release'
import { createMacHost } from './lib/release-host'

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

install 和 uninstall 在 AIRI 开着时会拒绝修改。先在菜单栏退出 AIRI。

给一台 Mac 装机、查版本、退回（说明见 README）：
  npm run release:prepare -- --commit <完整提交号>   导出、装依赖、打包、验哈希，不碰运行中的 AIRI
  npm run release:switch -- --commit <完整提交号>    换上准备好的版本；AIRI 不用退出，她消失一两秒再回来
  npm run release:status                             现在装的提交、装机时间、上一版
  npm run release:rollback                           退回上一版
  npm run release:restart                            立即退出并重开 AIRI（官方应用升级后用，时机由你选）
第一次装、或命令提示要退出时，先自己退出 AIRI 再运行 switch。

装机命令另有的选项（括号里是环境变量）：
  --state <目录>          候选和装机记录（NATSUME_INSTALL_STATE）。默认 ~/.local/state/natsume-install
  --repo <目录>           取候选提交的仓库（NATSUME_INSTALL_REPO）。默认脚本所在的这一份
  --speech-cache <目录>   已经备好的语音依赖缓存，prepare 用（NATSUME_SPEECH_CACHE）
  --raycast-dir <目录>    装好的 Raycast 扩展（NATSUME_RAYCAST_DIR）。默认 ~/.config/raycast/extensions/natsume
  --support-dir <目录>    夏目的控制口所在目录（NATSUME_SUPPORT_DIR）。默认 ~/Library/Application Support/natsume
  --switch <名>=on|off    决定一个搁置的开关，switch 用，每个开关写一次
  --owner-approved-skip-tests
                          主人同意跳过：没有全套通过记录也换，并写进装机记录
代理照平常的 https_proxy 环境变量。`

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
      'commit': { type: 'string' },
      'state': { type: 'string' },
      'repo': { type: 'string' },
      'speech-cache': { type: 'string' },
      'raycast-dir': { type: 'string' },
      'support-dir': { type: 'string' },
      'switch': { type: 'string', multiple: true },
      'owner-approved-skip-tests': { type: 'boolean' },
      'help': { type: 'boolean', short: 'h' },
    },
  })
  const command = positionals[0]
  const release = command === 'prepare' || command === 'switch' || command === 'status' || command === 'rollback' || command === 'restart'
  if (values.help || (command !== 'install' && command !== 'uninstall' && !release) || positionals.length > 1) {
    console.info(usage)
    return values.help ? 0 : 2
  }
  if (values['skip-core'] && values['require-core']) {
    console.error('--skip-core 和 --require-core 不能同时用。')
    return 2
  }

  const home = homedir()
  const path = (value: string): string => resolve(expandHome(value, home))
  const userData = path(values['user-data'] ?? join(home, 'Library', 'Application Support', 'ai.moeru.airi'))
  const log = {
    info: (message: string) => console.info(message),
    warn: (message: string) => console.warn(`注意：${message}`),
  }

  if (release) {
    const paths = {
      state: path(values.state ?? env.NATSUME_INSTALL_STATE ?? join(home, '.local', 'state', 'natsume-install')),
      userData,
      appBundle: path(values.app ?? '/Applications/AIRI.app'),
      raycastDir: path(values['raycast-dir'] ?? env.NATSUME_RAYCAST_DIR ?? join(home, '.config', 'raycast', 'extensions', 'natsume')),
      supportDir: path(values['support-dir'] ?? env.NATSUME_SUPPORT_DIR ?? join(home, 'Library', 'Application Support', 'natsume')),
    }
    if (command === 'status') {
      for (const line of await releaseStatus(paths))
        console.info(line)
      return 0
    }
    const common = { paths, host: createMacHost(paths, home), log }
    if (command === 'rollback') {
      await rollbackRelease(common)
      return 0
    }
    if (command === 'restart') {
      await restartRelease(common)
      return 0
    }
    const repo = path(values.repo ?? env.NATSUME_INSTALL_REPO ?? repoRoot)
    const commit = values.commit ?? ''
    if (command === 'prepare') {
      const speechCache = values['speech-cache'] ?? env.NATSUME_SPEECH_CACHE
      if (!speechCache) {
        console.error('prepare 要语音依赖缓存：用 --speech-cache 或 NATSUME_SPEECH_CACHE 指定。')
        return 2
      }
      await prepareRelease({ ...common, repo, commit, speechCache: path(speechCache) })
      console.info(`准备好了。换上运行：npm run release:switch -- --commit ${commit}`)
      return 0
    }
    const switches: Record<string, SwitchChoice> = {}
    for (const item of values.switch ?? []) {
      const [key, choice, ...rest] = item.split('=')
      if (!key || (choice !== 'on' && choice !== 'off') || rest.length > 0) {
        console.error(`--switch 要写成 名=on 或 名=off，不能是 ${item}`)
        return 2
      }
      switches[key] = choice
    }
    await switchRelease({
      ...common,
      repo,
      commit,
      switches,
      ownerApprovedSkipTests: values['owner-approved-skip-tests'] ?? false,
      createUserData: values['create-user-data'] ?? false,
    })
    return 0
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
    sourceDir: path(values.source ?? join(repoRoot, 'dist', 'natsume')),
    appBundle: path(values.app ?? '/Applications/AIRI.app'),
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

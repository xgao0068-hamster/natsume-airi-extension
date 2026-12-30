import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

import { build } from 'esbuild'
import type { BuildOptions as EsbuildOptions } from 'esbuild'

import { MANIFEST_FILE_NAME } from '../../extension/shared/identity'
import { formatDiagnostics, parseManifestText, resolveEntrypoint } from './manifest'
import { buildSpeechHelpers } from './speech-build'
import { capabilitiesFile, checkSpeechFiles } from './speech-package'
import type { ExtensionManifest } from './manifest'

/** The files of the stage folder that the build copies as they are. */
const STAGE_FILES = ['index.html', 'stage.css', 'preload.cjs']
const run = promisify(execFile)

export interface BuildOptions {
  /** The repository root. */
  repoRoot: string
  /** Where the self-contained folder goes. The folder is removed first. */
  outDir: string
  /** The entry source file. The default is `extension/main/index.ts`. Tests use it. */
  entry?: string
  /** Explicitly build without dictation, even when the cache is available. */
  withoutSpeech?: boolean
  /** Tests can replace the native compiler on hosts without the macOS SDK. */
  compileWindowHelper?: typeof compileWindowHelper
  /** Tests can replace `codesign`, which only macOS has. */
  signApp?: typeof signApp
}

export interface BuildReport {
  outDir: string
  manifest: ExtensionManifest
  entryFile: string
  /** The imports that stay in the output. All of them are built-in modules or `electron`. */
  externalImports: string[]
}

/** The modules that the host process has at run time without any package folder. */
function isProvidedByHost(specifier: string): boolean {
  return specifier === 'electron'
    || specifier.startsWith('node:')
    || builtinModules.includes(specifier)
}

export async function compileWindowHelper(sourceFile: string, outputFile: string, minMacos = '12.0'): Promise<void> {
  if (process.platform !== 'darwin')
    throw new Error('构建 natsume-windows、natsume-play 和 natsume-sense 需要 macOS、Swift 编译器（swiftc）和 macOS SDK。')
  const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  try {
    await run('swiftc', ['-O', '-target', `${arch}-apple-macosx${minMacos}`, sourceFile, '-o', outputFile])
  }
  catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`无法编译 Swift 小程序。请安装 Xcode 或 Xcode Command Line Tools，并确认 swiftc 和 macOS SDK 可用。\n${detail}`)
  }
}

/** The identifier under which macOS keeps the permission of the helper. */
export const EVENTS_APP_ID = 'local.zhimo.natsume-events'

/**
 * The helper of reminders and calendar is an application of its own, so that macOS asks for it by this name.
 * The official application has no usage text for this data, so a plain program under it would be refused.
 */
const EVENTS_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${EVENTS_APP_ID}</string>
<key>CFBundleName</key><string>夏目提醒（AIRI）</string>
<key>CFBundleDisplayName</key><string>夏目提醒（AIRI）</string>
<key>CFBundleExecutable</key><string>natsume-events</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>LSUIElement</key><true/>
<key>NSRemindersFullAccessUsageDescription</key><string>夏目要读你今天的待办，到点提醒你、点完成时帮你标上。</string>
<key>NSRemindersUsageDescription</key><string>夏目要读你今天的待办，到点提醒你、点完成时帮你标上。</string>
<key>NSCalendarsFullAccessUsageDescription</key><string>夏目要读今天和明天的课表、会议，开始前提醒你。</string>
<key>NSCalendarsUsageDescription</key><string>夏目要读今天和明天的课表、会议，开始前提醒你。</string>
</dict></plist>
`

export async function signApp(app: string): Promise<void> {
  await run('codesign', ['-s', '-', '--force', '--identifier', EVENTS_APP_ID, app])
}

/**
 * Bundles the script of the stage page into one file for the renderer.
 *
 * The page cannot import a package at run time, so every package goes into the file. The Live2D
 * Cubism Core is not one of them: the page loads it with its own script tag from the install folder.
 */
export async function buildStageScript(repoRoot: string, outFile: string, nodeModules = join(repoRoot, 'node_modules')): Promise<void> {
  await build({
    entryPoints: [join(repoRoot, 'extension', 'stage', 'src', 'main.ts')],
    outfile: outFile,
    bundle: true,
    // One file, started when the page loads it. A dynamic import in the source runs later inside the same file.
    format: 'iife',
    platform: 'browser',
    target: 'chrome120',
    absWorkingDir: repoRoot,
    nodePaths: [nodeModules],
    tsconfig: join(repoRoot, 'extension', 'stage', 'tsconfig.json'),
    define: { 'process.env.NODE_ENV': '"production"' },
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'silent',
  })
}

/**
 * The page of the settings window. It is the page of the Hammerspoon plugin, with the style sheet put into
 * it, because the install folder has no `design` folder.
 */
export async function buildSettingsPage(repoRoot: string, outDir: string): Promise<void> {
  const page = await readFile(join(repoRoot, 'hammerspoon', 'plugins', 'natsume-settings', 'settings.html'), 'utf8')
  const style = await readFile(join(repoRoot, 'design', 'zhimo.css'), 'utf8')
  const link = '<link rel="stylesheet" href="../../../design/zhimo.css">'
  if (!page.includes(link))
    throw new Error('The settings page does not link the style sheet as expected.')
  await mkdir(outDir, { recursive: true })
  // Let the system choose fallback glyphs in Electron without changing the shared design tokens.
  const fonts = `:root {
  --zm-font-ui: Archivo, system-ui, sans-serif;
  --zm-font-mono: "Maple Mono NF CN", ui-monospace, monospace;
}`
  await writeFile(join(outDir, 'settings.html'), page.replace(link, () => `<style>\n${style}\n${fonts}</style>`))
  await copyFile(join(repoRoot, 'extension', 'settings', 'preload.cjs'), join(outDir, 'preload.cjs'))
}

/**
 * Builds the extension into one self-contained folder.
 *
 * The AIRI host loads the entrypoint with a dynamic `import()` from the install
 * folder, where no `node_modules` exists. A bare import of a package fails
 * there. So the build bundles every package into the entry file and fails when
 * an import other than a Node built-in or `electron` is left in the output.
 */
export async function buildExtension(options: BuildOptions): Promise<BuildReport> {
  const manifestPath = join(options.repoRoot, 'extension', MANIFEST_FILE_NAME)
  const parsed = parseManifestText(await readFile(manifestPath, 'utf8'))
  if (!parsed.success)
    throw new Error(`The manifest is not valid: ${formatDiagnostics(parsed.diagnostics)}`)
  const manifest = parsed.manifest

  const packageJson = JSON.parse(await readFile(join(options.repoRoot, 'package.json'), 'utf8')) as { version?: string }
  if (packageJson.version !== manifest.version)
    throw new Error(`The manifest version ${manifest.version} and the package version ${String(packageJson.version)} differ.`)

  const entrypoint = resolveEntrypoint(manifest, 'electron')
  if (!entrypoint || isAbsolute(entrypoint) || !entrypoint.endsWith('.mjs'))
    throw new Error('The electron entrypoint must be a relative path to an .mjs file.')
  const outDir = resolve(options.outDir)
  const entryFile = resolve(outDir, entrypoint)
  const fromOutDir = relative(outDir, entryFile)
  if (fromOutDir.startsWith('..') || isAbsolute(fromOutDir))
    throw new Error('The electron entrypoint is outside the output folder.')

  await rm(outDir, { recursive: true, force: true })
  await mkdir(dirname(entryFile), { recursive: true })

  const bundleOptions = {
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    external: ['electron'],
    absWorkingDir: options.repoRoot,
    nodePaths: [join(options.repoRoot, 'node_modules')],
    // A bundled CommonJS package calls `require` for Node built-ins. An .mjs file has no `require`.
    banner: { js: 'import { createRequire as __createRequire } from \'node:module\'; const require = __createRequire(import.meta.url);' },
    metafile: true,
    sourcemap: false,
    legalComments: 'none',
    logLevel: 'silent',
  } satisfies EsbuildOptions
  const bodySourceDir = join(options.repoRoot, 'extension', 'body')
  const result = await build({
    ...bundleOptions,
    entryPoints: {
      [fromOutDir.slice(0, -'.mjs'.length)]: options.entry ?? join(options.repoRoot, 'extension', 'main', 'index.ts'),
      [relative(outDir, join(dirname(entryFile), 'body'))]: join(bodySourceDir, 'process.ts'),
      [relative(outDir, join(dirname(entryFile), 'voice'))]: join(options.repoRoot, 'extension', 'voice', 'process.ts'),
      [relative(outDir, join(dirname(entryFile), 'watch'))]: join(options.repoRoot, 'extension', 'watch', 'process.ts'),
      [relative(outDir, join(dirname(entryFile), 'listen'))]: join(options.repoRoot, 'extension', 'listen', 'process.ts'),
    },
    outdir: outDir,
    outExtension: { '.js': '.mjs' },
  })

  const externalImports = new Set<string>()
  for (const output of Object.values(result.metafile.outputs)) {
    for (const item of output.imports) {
      if (item.external)
        externalImports.add(item.path)
    }
  }
  const unresolved = [...externalImports].filter(specifier => !isProvidedByHost(specifier))
  if (unresolved.length > 0)
    throw new Error(`The output has imports that the host cannot resolve: ${unresolved.join(', ')}`)

  const speech = !options.withoutSpeech
  if (speech)
    await buildSpeechHelpers(options.repoRoot, dirname(entryFile))
  const compile = options.compileWindowHelper ?? compileWindowHelper
  const windowHelper = join(dirname(entryFile), 'natsume-windows')
  await compile(join(bodySourceDir, 'windows.swift'), windowHelper)
  await copyFile(windowHelper, join(dirname(entryFile), 'natsume-input'))
  // The player of her voice. It is the same source that Hammerspoon compiles on its own.
  await compile(join(options.repoRoot, 'hammerspoon', 'plugins', 'natsume', 'play.swift'), join(dirname(entryFile), 'natsume-play'))
  // The sensors of the desktop watchers: the application in front, camera and microphone in use, volume, theme.
  await compile(join(options.repoRoot, 'extension', 'watch', 'sense.swift'), join(dirname(entryFile), 'natsume-sense'))
  await compile(join(options.repoRoot, 'extension', 'watch', 'bar.swift'), join(dirname(entryFile), 'natsume-bar'))
  await compile(join(options.repoRoot, 'extension', 'watch', 'keys.swift'), join(dirname(entryFile), 'natsume-keys'))
  // Listening: the tip and dictation, and the three permissions. The listen process starts them.
  await compile(join(options.repoRoot, 'extension', 'listen', 'native', 'Tip.swift'), join(dirname(entryFile), 'natsume-tip'))
  await compile(join(options.repoRoot, 'extension', 'listen', 'native', 'Permission.swift'), join(dirname(entryFile), 'natsume-permission'))
  await compile(join(options.repoRoot, 'hammerspoon', 'plugins', 'natsume-desktop', 'out-probe.swift'), join(dirname(entryFile), 'natsume-out-probe'))
  // The beat of the sound of the Mac. ScreenCaptureKit gives sound from macOS 13 on.
  await compile(join(options.repoRoot, 'extension', 'watch', 'beats.swift'), join(dirname(entryFile), 'natsume-beats'), '13.0')
  // The words of a screenshot, read on this Mac. It is the same source that Hammerspoon compiles on its own.
  await compile(join(options.repoRoot, 'hammerspoon', 'core', 'ocr.swift'), join(dirname(entryFile), 'natsume-ocr'))
  // Reminders and calendar. It is the same source that Hammerspoon compiles on its own.
  const eventsApp = join(dirname(entryFile), 'natsume-events.app')
  await mkdir(join(eventsApp, 'Contents', 'MacOS'), { recursive: true })
  await writeFile(join(eventsApp, 'Contents', 'Info.plist'), EVENTS_PLIST)
  await compile(join(options.repoRoot, 'hammerspoon', 'plugins', 'natsume-reminders', 'reminders.swift'), join(eventsApp, 'Contents', 'MacOS', 'natsume-events'))
  await (options.signApp ?? signApp)(eventsApp)
  // The watch process runs this with `osascript`: the system "now playing".
  await copyFile(join(options.repoRoot, 'extension', 'watch', 'nowplaying.js'), join(dirname(entryFile), 'nowplaying.js'))
  // The stage page and its preload script are loaded by the window as files. The preload
  // script is CommonJS and cannot be bundled into the entry module.
  await mkdir(join(outDir, 'stage'), { recursive: true })
  for (const name of STAGE_FILES)
    await copyFile(join(options.repoRoot, 'extension', 'stage', name), join(outDir, 'stage', name))
  // The models are the poses of the stage. The copy shares the disk blocks where the system can do that.
  await cp(join(options.repoRoot, 'extension', 'stage', 'models'), join(outDir, 'stage', 'models'), {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
  })
  await buildStageScript(options.repoRoot, join(outDir, 'stage', 'stage.js'))
  await buildSettingsPage(options.repoRoot, join(outDir, 'settings'))
  await checkSpeechFiles(dirname(entryFile), speech)
  await writeFile(join(outDir, capabilitiesFile), JSON.stringify({ speech }))
  await copyFile(manifestPath, join(outDir, MANIFEST_FILE_NAME))
  return { outDir, manifest, entryFile, externalImports: [...externalImports].sort() }
}

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { access, copyFile, cp, mkdir, mkdtemp, rename, rm, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const sherpaVersion = '2.0.3'
const whisperVersion = '1.8.3'
const whisperRevision = '5359861c739e955e79d9a303bcbc70fb988958b1'

interface Artifact {
  name: string
  url: string
  sha256: string
}

function sherpaArchive(arch: 'arm64' | 'x64'): Artifact {
  const name = `sherpa-onnx-v${sherpaVersion}-osx-${arch}-shared-lib.tar.bz2`
  return {
    name,
    url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${sherpaVersion}/${name}`,
    sha256: arch === 'arm64'
      ? '632ea83f617d9995f01a889cc61f19579e64b0964f67e84a3526a94a049d0c70'
      : 'eb9aaf3fcad6d81d38425356dacaaddc507516c8f8b222128d0f473c5199ca2a',
  }
}

const sherpaHeader: Artifact = {
  name: `sherpa-onnx-v${sherpaVersion}-c-api.h`,
  url: `https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v${sherpaVersion}/sherpa-onnx/c-api/c-api.h`,
  sha256: '1f738de63a206328253ff471edda96b011fa1bd6f2a028f82967a7761abc2edd',
}

const whisperArchive: Artifact = {
  name: `whisper-v${whisperVersion}-xcframework.zip`,
  url: `https://github.com/ggml-org/whisper.cpp/releases/download/v${whisperVersion}/whisper-v${whisperVersion}-xcframework.zip`,
  sha256: 'a970006f256c8e689bc79e73f7fa7ddb8c1ed2703ad43ee48eb545b5bb6de6af',
}

const whisperModel: Artifact = {
  name: 'ggml-large-v3-turbo-q5_0.bin',
  url: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${whisperRevision}/ggml-large-v3-turbo-q5_0.bin`,
  sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
}

async function digest(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path))
    hash.update(chunk)
  return hash.digest('hex')
}

async function cached(directory: string, asset: Artifact, download: boolean): Promise<string | undefined> {
  const path = join(directory, asset.name)
  const exists = await access(path).then(() => true, () => false)
  if (exists) {
    if (await digest(path) !== asset.sha256)
      throw new Error(`语音依赖的 SHA-256 校验失败：${asset.name}`)
    return path
  }
  if (!download)
    return undefined
  await mkdir(directory, { recursive: true })
  const space = await statfs(directory, { bigint: true })
  if (space.bavail * space.bsize < 3n * 1024n ** 3n)
    throw new Error('语音依赖下载前需要至少 3 GiB 可用空间。')
  const staging = await mkdtemp(join(directory, 'download-'))
  try {
    const temporary = join(staging, asset.name)
    await run('curl', ['--fail', '--location', '--silent', '--show-error', '--retry', '2',
      '--output', temporary, asset.url])
    if (await digest(temporary) !== asset.sha256)
      throw new Error(`语音依赖的 SHA-256 校验失败：${asset.name}`)
    await rename(temporary, path)
    return path
  }
  finally {
    await rm(staging, { force: true, recursive: true })
  }
}

export async function buildSpeechHelpers(repoRoot: string, output: string): Promise<void> {
  if (process.platform !== 'darwin')
    return
  const cache = process.env.NATSUME_SPEECH_CACHE
  if (!cache) {
    console.warn('跳过语音小程序：请设置 NATSUME_SPEECH_CACHE，详见 README。')
    return
  }
  const download = process.env.NATSUME_SPEECH_DOWNLOAD === '1'
  const archive = sherpaArchive(process.arch === 'arm64' ? 'arm64' : 'x64')
  const sherpa = await cached(cache, archive, download)
  const header = await cached(cache, sherpaHeader, download)
  const whisper = await cached(cache, whisperArchive, download)
  if (process.env.NATSUME_WHISPER_MODEL_DOWNLOAD === '1')
    await cached(cache, whisperModel, true)
  if (!sherpa || !header || !whisper)
    console.warn('语音小程序缺少预编译依赖。设置 NATSUME_SPEECH_DOWNLOAD=1 后重新构建可下载并校验。')
  if ((!sherpa || !header) && !whisper)
    return
  const work = await mkdtemp(join(cache, 'build-'))
  const native = join(repoRoot, 'extension', 'listen', 'native')
  const common = join(native, 'Audio.swift')
  const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64'
  try {
    if (sherpa && header) {
      await run('tar', ['-xjf', sherpa, '-C', work])
      const lib = join(work, archive.name.replace('.tar.bz2', ''), 'lib')
      const libraries = ['libsherpa-onnx-c-api.dylib', 'libonnxruntime.dylib']
      await run('swiftc', ['-O', '-target', `${architecture}-apple-macosx13.0`, '-import-objc-header', header, common,
        join(native, 'KeywordTokens.swift'), join(native, 'Sherpa.swift'), join(native, 'Speech.swift'),
        ...libraries.map(name => join(lib, name)),
        '-Xlinker', '-rpath', '-Xlinker', '@executable_path/speech-libs',
        '-o', join(output, 'natsume-speech')])
      const speechLibs = join(output, 'speech-libs')
      await mkdir(speechLibs, { recursive: true })
      for (const library of libraries)
        await copyFile(join(lib, library), join(speechLibs, library))
    }
    if (whisper) {
      await run('unzip', ['-q', whisper, '*/macos-arm64_x86_64/whisper.framework/*', '-d', work])
      const framework = join(work, 'build-apple', 'whisper.xcframework', 'macos-arm64_x86_64')
      await run('swiftc', ['-O', '-target', `${architecture}-apple-macosx13.3`, '-F', framework, '-import-objc-header',
        join(framework, 'whisper.framework', 'Headers', 'whisper.h'), common, join(native, 'Whisper.swift'),
        '-framework', 'whisper', '-lz', '-Xlinker', '-rpath', '-Xlinker', '@executable_path',
        '-o', join(output, 'natsume-whisper')])
      await cp(join(framework, 'whisper.framework'), join(output, 'whisper.framework'), {
        recursive: true,
        verbatimSymlinks: true,
      })
    }
  }
  finally {
    await rm(work, { force: true, recursive: true })
  }
}

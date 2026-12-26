import { constants } from 'node:fs'
import { access, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { lstatOrUndefined } from './fs-util'

export const capabilitiesFile = 'capabilities.json'
export const speechLibraries = ['libsherpa-onnx-c-api.dylib', 'libonnxruntime.dylib']

// The first two are built only for speech. The other helpers also serve the desktop.
const speechHelpers = ['natsume-speech', 'natsume-whisper']
const listenHelpers = [...speechHelpers, 'natsume-tip', 'natsume-keys', 'natsume-permission', 'natsume-sense']

/** Only an existing installation can predate the capabilities file. */
export async function declaredSpeech(directory: string): Promise<boolean | undefined> {
  const path = join(directory, capabilitiesFile)
  const info = await lstatOrUndefined(path)
  if (!info)
    return undefined
  if (info.isFile() && info.size <= 4096) {
    const text = await readFile(path, 'utf8')
    try {
      const value = JSON.parse(text)
      if (typeof value?.speech === 'boolean')
        return value.speech
    }
    catch {
      // Report the same actionable error for invalid JSON and invalid fields.
    }
  }
  throw new Error(`语音能力清单 ${capabilitiesFile} 格式不正确，请重新构建。`)
}

export async function hasSpeechHelper(directory: string): Promise<boolean> {
  for (const name of speechHelpers) {
    if (await lstatOrUndefined(join(directory, name)))
      return true
  }
  return false
}

/** Check the fixed runtime contract, never a list of paths supplied by the package. */
export async function checkSpeechFiles(directory: string, speech: boolean): Promise<void> {
  if (!speech) {
    if (await hasSpeechHelper(directory))
      throw new Error(`${capabilitiesFile} 声明无语音，但包里有语音小程序，请重新构建。`)
    return
  }

  const files = ['listen.mjs', ...speechLibraries.map(name => join('speech-libs', name)), 'whisper.framework/whisper']
  for (const name of [...listenHelpers, ...files]) {
    const path = join(directory, name)
    const executable = listenHelpers.includes(name)
    // The framework binary may be a relative link. The installer checks containment first.
    const info = await stat(path).catch(() => undefined)
    if (!info?.isFile() || !info.size)
      throw new Error(`语音组件缺失或为空：${name}。请重新构建。`)
    const mode = executable ? constants.R_OK | constants.X_OK : constants.R_OK
    await access(path, mode).catch(() => {
      throw new Error(`语音组件无法读取或执行：${name}。请检查权限。`)
    })
  }
}

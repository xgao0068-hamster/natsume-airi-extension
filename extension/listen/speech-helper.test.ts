/** The Node side of the helper, against a shell script that answers in its place. */
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createSpawnRecorder, embedVoices, readDefaultInput } from './speech-helper'
import type { RecorderExit } from './mic'

const SCRIPT = `#!/bin/sh
case "$1" in
  --device) echo '{"device":"Test Microphone"}' ;;
  --voice-embed)
    echo '{"ready":true}'
    while read -r line; do
      case "$line" in
        quit) exit 0 ;;
        *missing*) echo '{"error":"bad_audio"}' ;;
        *) echo '{"embedding":[1,0]}' ;;
      esac
    done ;;
  *) while read -r line; do echo "$line"; done ;;
esac
`

describe.skipIf(process.platform === 'win32')('the process of the helper', () => {
  let folder = ''
  let binary = ''

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), 'natsume-helper-'))
    binary = join(folder, 'natsume-speech')
    await writeFile(binary, SCRIPT)
    await chmod(binary, 0o755)
  })

  afterAll(() => rm(folder, { recursive: true, force: true }))

  it('passes lines both ways and tells when it ends', async () => {
    const lines: string[] = []
    let exit: (info: RecorderExit) => void = () => {}
    const exited = new Promise<RecorderExit>((resolve) => {
      exit = resolve
    })
    let heard: () => void = () => {}
    const first = new Promise<void>((resolve) => {
      heard = resolve
    })
    const recorder = createSpawnRecorder(binary)(['--wake', 'off'], {
      line: (text) => {
        lines.push(text)
        heard()
      },
      exit,
    })!
    recorder.send('wake on')
    await first
    expect(lines).toEqual(['wake on'])
    recorder.stop()
    expect((await exited).startFailed).toBe(false)
  })

  it('tells of a helper that is not there as a failed start', async () => {
    const info = await new Promise<RecorderExit>((resolve) => {
      const recorder = createSpawnRecorder(join(folder, 'none'))([], { line: () => {}, exit: resolve })
      recorder?.send('wake on')
    })
    expect(info.startFailed).toBe(true)
  })

  it('reads the name of the default microphone', async () => {
    expect(await readDefaultInput(binary)).toBe('Test Microphone')
    expect(await readDefaultInput(join(folder, 'none'))).toBeUndefined()
  })

  it('gets one embedding for each file, and none for a file that cannot be read', async () => {
    expect(await embedVoices(binary, 'model', ['a.wav', 'missing.wav'])).toEqual([[1, 0], null])
    await expect(embedVoices(join(folder, 'none'), 'model', ['a.wav'])).rejects.toThrow()
  })
})

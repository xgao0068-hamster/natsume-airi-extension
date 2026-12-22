import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach } from 'vitest'

import type { RunningState } from './running'

const created: string[] = []

afterEach(async () => {
  for (const directory of created.splice(0))
    await rm(directory, { recursive: true, force: true })
})

/** Makes a temporary directory that the test run removes afterwards. */
export async function tempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'natsume-test-'))
  created.push(directory)
  return directory
}

export async function writeText(path: string, text: string | Buffer): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}

export const closed = async (): Promise<RunningState> => ({ state: 'closed' })
export const running = async (): Promise<RunningState> => ({ state: 'running', reason: 'test' })
export const undecided = async (): Promise<RunningState> => ({ state: 'unknown', reason: 'test' })

/** A body of a file that passes the Cubism Core check. It is not the real library. */
export function fakeCore(): Buffer {
  return Buffer.from(`/* fake core for tests */ var Live2DCubismCore = {};${' '.repeat(20_000)}`)
}

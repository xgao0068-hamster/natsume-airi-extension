/** "Quiet" says the same on the menu bar, on the menu of her body, and in Raycast. */
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { QUIET_TEXT } from './own-menu'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (path: string): Promise<string> => readFile(join(root, path), 'utf8')

describe('the words of "quiet"', () => {
  it('are the same in the three places', async () => {
    const meaning = QUIET_TEXT.replace('安静：', '')
    expect(await read('extension/body/windows.swift')).toContain(`item("${QUIET_TEXT}", "quiet")`)
    const manifest = JSON.parse(await read('raycast/package.json')) as { commands: Array<{ name: string, description: string }> }
    expect(manifest.commands.find(command => command.name === 'quiet-natsume')?.description).toBe(`${QUIET_TEXT}。`)
    expect(await read('raycast/src/lib/texts.ts')).toContain(`quietOn: '夏目安静了：${meaning}'`)
  })
})

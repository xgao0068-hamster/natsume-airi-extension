import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('the table of what becomes of each file of Hammerspoon', () => {
  it('names every file of `hammerspoon/core` and `hammerspoon/plugins`, beside its folder', async () => {
    const doc = await readFile(join(root, 'docs', 'hammerspoon-move-settings.md'), 'utf8')
    const rows = doc.split('\n').filter(line => line.startsWith('| `'))
    const missing: string[] = []
    for (const top of ['core', 'plugins']) {
      const entries = await readdir(join(root, 'hammerspoon', top), { recursive: true, withFileTypes: true })
      for (const entry of entries.filter(item => item.isFile() && !item.name.startsWith('.'))) {
        const folder = entry.parentPath.slice(join(root, 'hammerspoon').length + 1)
        if (!rows.some(line => line.startsWith(`| \`${folder}/`) && line.includes(`\`${entry.name}\``)))
          missing.push(`${folder}/${entry.name}`)
      }
    }
    expect(missing).toEqual([])
  })
})

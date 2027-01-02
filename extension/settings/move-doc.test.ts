import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('the table of what becomes of each file of Hammerspoon', () => {
  it('names every file of `hammerspoon/core` and `hammerspoon/plugins`, beside its folder', async () => {
    const doc = await readFile(join(root, 'docs', 'hammerspoon-move-settings.md'), 'utf8')
    const rows = doc.split('\n').filter(line => line.startsWith('| `'))
    // The files as they were at the tag `hammerspoon-last`.
    const files = JSON.parse(await readFile(join(root, 'extension', 'legacy-fixtures', 'file-list.json'), 'utf8')) as string[]
    expect(files.length).toBeGreaterThan(200)
    const missing = files.filter((file) => {
      const cut = file.lastIndexOf('/')
      return !rows.some(line => line.startsWith(`| \`${file.slice(0, cut)}/`) && line.includes(`\`${file.slice(cut + 1)}\``))
    })
    expect(missing).toEqual([])
  })
})

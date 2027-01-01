/** Each row of the window of the settings is read by code: a switch that nothing reads does not belong on it. */
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { DESK_CONFIG_KEYS, settingOf } from './apply'
import pages from './pages.json'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

async function sources(dir: string, wanted: (path: string) => boolean): Promise<Array<{ path: string, text: string }>> {
  const out: Array<{ path: string, text: string }> = []
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`
    if (entry.isDirectory() && entry.name !== 'node_modules')
      out.push(...await sources(path, wanted))
    else if (entry.isFile() && wanted(path))
      out.push({ path, text: await readFile(join(root, path), 'utf8') })
  }
  return out
}

const textOf = (files: Array<{ text: string }>): string => files.map(file => file.text).join('\n')

const rows = (pages as Array<{ groups: Array<{ hs?: boolean, entries: Array<string | { block: string }> }> }>)
  .flatMap(page => page.groups.flatMap(group => group.entries
    .filter((entry): entry is string => typeof entry === 'string')
    .map(key => ({ key, hs: group.hs === true }))))

describe('the rows of the settings window', () => {
  it('each have code that reads them', async () => {
    const code = await sources('extension', path => path.endsWith('.ts') && !path.endsWith('.test.ts') && !path.endsWith('test-support.ts'))
    // The page itself draws a row, and that is no reading. Nor is the table of defaults of the watch process.
    const read = textOf(code.filter(file => file.path !== 'extension/settings/panel.ts'))
    const watch = textOf(code.filter(file => file.path.startsWith('extension/watch/') && file.path !== 'extension/watch/settings.ts'))
    // The keys that the Lua side of Hammerspoon names, frozen at the tag `hammerspoon-last`.
    const lua = JSON.parse(await readFile(join(root, 'extension', 'legacy-fixtures', 'lua-setting-keys.json'), 'utf8')) as string[]
    const unread = rows.filter(({ key, hs }) => {
      // Only Hammerspoon reads the rows of its groups.
      if (hs)
        return !lua.includes(key)
      // A key of the watch process is only sent to it: the watch process must use it.
      const name = DESK_CONFIG_KEYS.find(item => settingOf(item) === key)
      if (name !== undefined)
        return !new RegExp(`\\.${name}\\b|\\{[^{}]*\\b${name}\\b[^{}]*\\}\\s*=\\s*ctx\\.config\\(\\)`).test(watch)
      return !read.includes(`'${key}'`)
    })
    expect(unread.map(row => row.key)).toEqual([])
  })
})

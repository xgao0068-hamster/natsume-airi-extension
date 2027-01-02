import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const lib = dirname(fileURLToPath(import.meta.url))
const src = join(lib, '..')

interface Source {
  /** The path under `raycast/src`. */
  name: string
  text: string
}

async function sources(dir: string, prefix = ''): Promise<Source[]> {
  const out: Source[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      out.push(...await sources(join(dir, entry.name), `${prefix}${entry.name}/`))
    }
    else if (/\.(?:ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.test.ts') && entry.name !== 'test-support.ts') {
      out.push({ name: `${prefix}${entry.name}`, text: await readFile(join(dir, entry.name), 'utf8') })
    }
  }
  return out
}

/** The code of a file without its `//` comment lines and block comments. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(line => !line.trim().startsWith('//')).join('\n')
}

describe('rules for the Raycast extension, checked in the source', () => {
  it('has files to check', async () => {
    const names = (await sources(src)).map(file => file.name)
    expect(names).toEqual(expect.arrayContaining(['ask-natsume.tsx', 'run-shortcut.tsx', 'lib/ask-client.ts', 'lib/control.ts', 'lib/shortcuts.ts', 'env.ts']))
  })

  it('never reads the clipboard, the selected text, a window title, or an app name', async () => {
    // Writing to the clipboard is for the "copy the answer" action. It is allowed.
    const forbidden = [
      /getSelectedText/,
      /getSelectedFinderItems/,
      /getFrontmostApplication/,
      /getApplications/,
      /getDefaultApplication/,
      /getRunningApplications/,
      /Clipboard\.read/,
      /Clipboard\.paste/,
      /useClipboard/,
      /pbpaste/,
      /osascript/,
      /AppleScript/i,
      /System Events/,
      /windowTitle|activeWindow|frontmost/i,
    ]
    for (const file of await sources(src)) {
      for (const pattern of forbidden)
        expect(code(file.text), `${file.name} matches ${pattern}`).not.toMatch(pattern)
    }
  })

  it('starts a process only in exec-node.ts, with an argument list, with no shell', async () => {
    for (const file of await sources(src)) {
      const text = code(file.text)
      if (file.name === 'lib/exec-node.ts') {
        expect(text).toContain('shell: false')
        expect(text).toContain('\'ignore\', \'pipe\', \'pipe\'')
        expect(text).not.toMatch(/\bexec(?:Sync)?\(|execFileSync|spawnSync|shell:\s*true/)
        continue
      }
      expect(text, file.name).not.toContain('child_process')
      expect(text, file.name).not.toMatch(/\bexec(?:Sync|File|FileSync)?\(|\bspawn(?:Sync)?\(|shell:\s*true/)
    }
  })

  it('uses `/usr/bin/shortcuts` by its full path and builds no shell text from a name', async () => {
    const shortcuts = await readFile(join(lib, 'shortcuts.ts'), 'utf8')
    expect(shortcuts).toContain('\'/usr/bin/shortcuts\'')
    expect(shortcuts).toContain('[\'run\', name]')
    expect(shortcuts).not.toMatch(/`[^`]*\$\{name\}/)
  })

  it('opens a socket only on this Mac: the control socket, and a look at the loopback port', async () => {
    for (const file of await sources(src)) {
      const text = code(file.text)
      expect(text, file.name).not.toMatch(/https?:\/\//)
      expect(text, file.name).not.toMatch(/\bfetch\(/)
      expect(text, file.name).not.toMatch(/from 'node:(?:http|https|dgram|tls)'/)
      if (file.name !== 'lib/control-net.ts')
        expect(text, file.name).not.toContain('createConnection')
    }
    expect(code(await readFile(join(lib, 'control-net.ts'), 'utf8'))).toContain('const LOOPBACK_HOST = \'127.0.0.1\'')
  })

  it('never talks to the official channel and never reads its token', async () => {
    for (const file of await sources(src)) {
      const text = code(file.text)
      expect(text, file.name).not.toMatch(/ws:\/\/|WebSocket/)
      expect(text, file.name).not.toMatch(/server-channel-config|authToken|input:text|module:authenticate/)
      expect(text, file.name).not.toMatch(/getPreferenceValues/)
    }
  })

  it('writes the line of a question in one place, and once', async () => {
    const writers = (await sources(src)).filter(file => /askLine\(options/.test(code(file.text)))
    expect(writers.map(file => file.name)).toEqual(['lib/ask-client.ts'])
    expect(code(writers[0]!.text).match(/\.write\(/g)).toHaveLength(1)
  })

  it('has no log of the token or of the question, and no console output', async () => {
    for (const file of await sources(src)) {
      const text = code(file.text)
      expect(text, file.name).not.toMatch(/console\.\w+\(/)
      for (const call of text.matchAll(/\blog\(([^)]*)\)/g))
        expect(call[1], `${file.name}: ${call[0]}`).not.toMatch(/token|options\.text|question(?!\.length)/i)
    }
  })

  it('keeps the logic free of Raycast and React, so that the unit tests can run it', async () => {
    for (const file of (await sources(lib)).filter(entry => entry.name !== 'exec-node.ts')) {
      expect(file.text, file.name).not.toMatch(/from '@raycast\/|from 'react'/)
    }
  })

  it('keeps Chinese text out of the code, except in texts.ts', async () => {
    for (const file of await sources(src)) {
      if (file.name === 'lib/texts.ts')
        continue
      expect(file.text, file.name).not.toMatch(/[\u4E00-\u9FFF]/)
    }
  })

  it('tells of the use of the two commands of the work in the background', async () => {
    const views = code(await readFile(join(src, 'bot-views.tsx'), 'utf8'))
    expect(views).toContain('usePromise(() => noteUse(\'progress\', controlTransport()))')
    expect(views).toContain('usePromise(() => noteUse(\'leaving\', controlTransport()))')
  })

  it('does not start a question from a render or an effect', async () => {
    const files = await sources(src)
    for (const file of files.filter(entry => entry.name.endsWith('.tsx'))) {
      const text = code(file.text)
      expect(text, file.name).not.toMatch(/useEffect|useLayoutEffect|usePromise\([^)]*ask/i)
    }
    // The only place that makes a session on the screen is the submit handler and the manual "ask again".
    const screen = code(files.find(entry => entry.name === 'ask-natsume.tsx')?.text ?? '')
    expect(screen.match(/new AskSession\(/g)).toHaveLength(2)
    expect(screen).toContain('const askAgainByHand')
    expect(screen).toContain('function submit()')
  })
})

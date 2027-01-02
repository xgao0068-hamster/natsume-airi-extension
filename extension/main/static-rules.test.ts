import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { STAGE_WINDOW_OPTIONS } from './stage-window'

const dir = dirname(fileURLToPath(import.meta.url))

async function sourceFiles(): Promise<Array<{ name: string, text: string }>> {
  const names = (await readdir(dir)).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts') && name !== 'test-support.ts')
  return Promise.all(names.map(async name => ({ name, text: await readFile(join(dir, name), 'utf8') })))
}

describe('rules for the main layer, checked in the source', () => {
  it('has files to check', async () => {
    const names = (await sourceFiles()).map(file => file.name)
    expect(names).toEqual(expect.arrayContaining(['main-layer.ts', 'control-socket.ts', 'channel-client.ts', 'supervisor.ts', 'index.ts']))
  })

  it('does no synchronous file access and starts no process of its own', async () => {
    for (const file of await sourceFiles()) {
      expect(file.text, `${file.name} has a synchronous call`).not.toMatch(/\w+Sync\(/)
      expect(file.text, `${file.name} uses child_process`).not.toContain('child_process')
    }
  })

  it('calls Electron only in the entry file, which loads it with a dynamic import', async () => {
    const withRuntimeElectron: string[] = []
    for (const file of await sourceFiles()) {
      const withoutTypes = file.text.split('\n').filter(line => !line.startsWith('import type')).join('\n')
      if (/from 'electron'|require\('electron'\)|import\('electron'\)/.test(withoutTypes))
        withRuntimeElectron.push(file.name)
    }
    expect(withRuntimeElectron).toEqual(['index.ts'])
    const entry = await readFile(join(dir, 'index.ts'), 'utf8')
    expect(entry).toContain('import(\'electron\')')
    expect(entry).not.toMatch(/^import .* from 'electron'/m)
  })

  it('uses the same IPC channel names in the preload script and in the adapter', async () => {
    const adapter = await readFile(join(dir, 'electron-adapter.ts'), 'utf8')
    const preload = await readFile(join(dir, '..', 'stage', 'preload.cjs'), 'utf8')
    for (const constant of ['STAGE_TO_MAIN', 'MAIN_TO_STAGE']) {
      const inAdapter = new RegExp(`export const ${constant} = '([^']+)'`).exec(adapter)?.[1]
      expect(inAdapter, constant).toBeDefined()
      expect(preload, constant).toContain(`'${inAdapter}'`)
    }
  })

  it('does not change the umask of the shared process', async () => {
    for (const file of await sourceFiles())
      expect(file.text, file.name).not.toMatch(/umask\(/)
  })

  it('does not send a window title, a clipboard text, or an app name anywhere', async () => {
    for (const file of await sourceFiles()) {
      expect(file.text, file.name).not.toMatch(/clipboard|getFrontmost|frontmostApp/i)
    }
  })

  it('sends `context:update` from one place with one fixed text, and declares no tool', async () => {
    for (const file of await sourceFiles()) {
      const withoutComments = file.text.split('\n').filter(line => !line.trim().startsWith('*') && !line.trim().startsWith('//') && !line.trim().startsWith('/**')).join('\n')
      if (file.name === 'channel-client.ts') {
        const sends = [...withoutComments.matchAll(/sendUplink\(\w+, 'context:update', \{([^}]*)\}/g)]
        expect(sends).toHaveLength(1)
        expect(sends[0]![1]).toMatch(/text: REPLY_LANGUAGE_RULE,/)
        // A plain literal: nothing is put into it at run time.
        expect(withoutComments).toMatch(/export const REPLY_LANGUAGE_RULE = '[^'$]*'/)
      }
      else {
        expect(withoutComments, file.name).not.toContain('context:update')
      }
      expect(withoutComments, file.name).not.toContain('kit:announce')
    }
  })
})

describe('the extension does not speak into the chat for you (PRO-1600)', () => {
  const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter(line => !line.trim().startsWith('//')).join('\n')

  it('sends `input:text` from one place, with the text that it was given and nothing else', async () => {
    for (const file of await sourceFiles()) {
      if (file.name !== 'channel-client.ts') {
        expect(code(file.text), file.name).not.toContain('input:text')
        continue
      }
      const sends = [...code(file.text).matchAll(/sendUplink\(\w+, 'input:text', (\{[^}]*\})/g)]
      expect(sends.map(send => send[1])).toEqual(['{ text }'])
    }
  })

  it('sends only a question that came in with `ask`, and only the queue sends it', async () => {
    const files = await sourceFiles()
    const callers = files.filter(file => /\.sendQuestion\(/.test(code(file.text))).map(file => file.name)
    expect(callers).toEqual(['ask-queue.ts'])
    const submitters = files.filter(file => /\.submit\(/.test(code(file.text))).map(file => file.name)
    expect(submitters).toEqual(['main-layer.ts'])
    const layer = code(files.find(file => file.name === 'main-layer.ts')!.text)
    expect(layer.match(/\.submit\(/g)).toHaveLength(1)
    // The first thing that `onAsk` does: nothing can change `question` before it is handed over.
    expect(layer).toMatch(/\bonAsk: \(question, tell\) => \{\s*const cancel = this\.asks\.submit\(question, tell\)\n/)
  })
})

describe('the options of the stage window', () => {
  it('is transparent, without a frame, and not shown before the stage is ready', () => {
    expect(STAGE_WINDOW_OPTIONS).toMatchObject({
      transparent: true,
      frame: false,
      show: false,
      alwaysOnTop: true,
      hasShadow: false,
      backgroundColor: '#00000000',
      // Without it macOS pushes a window down that would pass the menu bar, and her feet with it.
      enableLargerThanScreen: true,
    })
  })

  it('uses an all-Spaces panel that cannot become the key window', () => {
    expect(STAGE_WINDOW_OPTIONS.focusable).toBe(false)
    expect(STAGE_WINDOW_OPTIONS.type).toBe('panel')
    expect(STAGE_WINDOW_OPTIONS.acceptFirstMouse).toBe(true)
    expect(STAGE_WINDOW_OPTIONS.skipTaskbar).toBe(true)
  })

  it('runs the page in a sandbox, with no Node, and with a session of its own', () => {
    expect(STAGE_WINDOW_OPTIONS.webPreferences).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      webviewTag: false,
      partition: 'natsume-stage',
    })
  })

  it('is read-only data', () => {
    expect(Object.isFrozen(STAGE_WINDOW_OPTIONS)).toBe(true)
    expect(Object.isFrozen(STAGE_WINDOW_OPTIONS.webPreferences)).toBe(true)
  })
})

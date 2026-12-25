import { access, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CJK = /[\u4E00-\u9FFF]/

interface Command {
  name: string
  title: string
  description: string
  subtitle?: string
  mode: string
  arguments?: Array<{ name: string, type: string, placeholder: string, required?: boolean }>
}

interface Manifest {
  name: string
  title: string
  description: string
  icon: string
  author: string
  platforms: string[]
  commands: Command[]
  preferences: Array<{ name: string, type: string, title: string, description: string, required?: boolean }>
}

async function manifest(): Promise<Manifest> {
  return JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as Manifest
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  }
  catch {
    return false
  }
}

describe('the manifest of the Raycast extension', () => {
  it('has the commands of the card: ask, the control commands, and the shortcuts', async () => {
    const names = (await manifest()).commands.map(command => command.name)
    expect(names).toEqual([
      'ask-natsume',
      'show-natsume',
      'hide-natsume',
      'bigger-natsume',
      'smaller-natsume',
      'home-natsume',
      'say-natsume',
      'quiet-natsume',
      'unquiet-natsume',
      'run-shortcut',
      'settings-natsume',
    ])
  })

  it('has a file for every command, with an English name', async () => {
    for (const command of (await manifest()).commands) {
      expect(command.name, command.name).toMatch(/^[a-z][a-z-]*$/)
      const found = (await exists(join(root, 'src', `${command.name}.ts`))) || (await exists(join(root, 'src', `${command.name}.tsx`)))
      expect(found, command.name).toBe(true)
    }
  })

  it('has the names, the descriptions, and the hints in Chinese', async () => {
    const data = await manifest()
    expect(data.title).toMatch(CJK)
    expect(data.description).toMatch(CJK)
    for (const command of data.commands) {
      expect(command.title, command.name).toMatch(CJK)
      expect(command.description, command.name).toMatch(CJK)
      for (const argument of command.arguments ?? [])
        expect(argument.placeholder, command.name).toMatch(CJK)
    }
    for (const preference of data.preferences) {
      expect(preference.title, preference.name).toMatch(CJK)
      expect(preference.description, preference.name).toMatch(CJK)
    }
  })

  it('takes the token as a password and says that it is optional', async () => {
    const token = (await manifest()).preferences.find(preference => preference.name === 'token')
    expect(token?.type).toBe('password')
    expect(token?.required).toBe(false)
  })

  it('has a required text argument for the "say" command, and views for ask and shortcuts', async () => {
    const commands = new Map((await manifest()).commands.map(command => [command.name, command]))
    expect(commands.get('say-natsume')?.arguments).toEqual([expect.objectContaining({ name: 'text', type: 'text', required: true })])
    expect(commands.get('ask-natsume')?.mode).toBe('view')
    expect(commands.get('run-shortcut')?.mode).toBe('view')
    for (const name of ['show-natsume', 'hide-natsume', 'bigger-natsume', 'smaller-natsume', 'home-natsume', 'say-natsume', 'quiet-natsume', 'unquiet-natsume'])
      expect(commands.get(name)?.mode, name).toBe('no-view')
  })

  it('has an icon, is for macOS only, and names no real person or address', async () => {
    const data = await manifest()
    expect(await exists(join(root, 'assets', data.icon))).toBe(true)
    expect(data.platforms).toEqual(['macOS'])
    const text = await readFile(join(root, 'package.json'), 'utf8')
    expect(text).not.toMatch(/@[\w-]+\.\w+/)
    expect(text).not.toMatch(/\/Users\/|\/home\//)
    expect(data.author).toBe('natsume-airi-extension')
  })
})

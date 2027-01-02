/** The move of the hooks, each case in a home folder of its own. */
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import { migrateHooks } from './hook-paths'

const OLD = 'hammerspoon/plugins/natsume-desktop'
/** The three places where an earlier checkout had the hooks, below the home folder. */
const BEFORE = [
  `old-settings/old-app/${OLD}`,
  `airi/integrations/natsume-hammerspoon/${OLD}`,
  `natsume-airi-extension/${OLD}`,
]
const NEW = '$HOME/natsume-airi-extension/extension/hooks'

const folders: string[] = []
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })))
})

async function mac(files: Record<string, string> = {}) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'natsume-hooks-')))
  folders.push(home)
  const repo = join(home, 'natsume-airi-extension')
  await mkdir(join(repo, '.git'), { recursive: true })
  await mkdir(join(repo, 'extension', 'hooks'), { recursive: true })
  for (const name of ['zsh-hook.zsh', 'claude-hook.sh'])
    await writeFile(join(repo, 'extension', 'hooks', name), '')
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(home, name, '..'), { recursive: true })
    await writeFile(join(home, name), text)
  }
  const said: string[] = []
  let second = 0
  const run = (options: { dryRun?: boolean, repo?: string } = {}) => migrateHooks({
    home,
    repo: options.repo ?? repo,
    dryRun: options.dryRun,
    now: () => new Date(2027, 0, 2, 3, 4, second++),
    say: text => void said.push(text),
  })
  const read = (name: string) => readFile(join(home, name), 'utf8')
  const backups = async (folder = '') => (await readdir(join(home, folder))).filter(name => name.includes('.bak-')).sort()
  return { home, repo, run, read, backups, said }
}

const zshrc = (folder: string): string => [
  'export EDITOR=vim',
  '# zsh-hook.zsh is loaded below',
  `ZM_NATSUME_HOOK=$HOME/${folder}/zsh-hook.zsh`,
  '[[ -r $ZM_NATSUME_HOOK ]] && source $ZM_NATSUME_HOOK',
  'unset ZM_NATSUME_HOOK',
  '',
].join('\n')

const command = (folder: string, word: string): string => `sh "$HOME/${folder}/claude-hook.sh" ${word}`
const group = (text: string) => ({ hooks: [{ type: 'command', command: text, async: true, timeout: 5 }] })
const settings = (folder: string): string => `${JSON.stringify({
  model: 'example',
  hooks: {
    UserPromptSubmit: [group('echo mine'), group(command(folder, 'start'))],
    Notification: [{ matcher: 'permission_prompt', ...group(command(folder, 'wait')) }],
    Stop: [group(command(folder, 'done'))],
  },
}, null, 2)}\n`

describe('the move of the hooks', () => {
  it.each(BEFORE)('changes only its own paths, from %s, and a second run changes nothing', async (folder) => {
    const m = await mac({ '.zshrc': zshrc(folder), '.claude/settings.json': settings(folder) })
    expect(await m.run()).toBe(true)
    const zsh = await m.read('.zshrc')
    const claude = await m.read('.claude/settings.json')
    expect(zsh).toBe(zshrc(folder).replace(`$HOME/${folder}/zsh-hook.zsh`, `${NEW}/zsh-hook.zsh`))
    expect(claude).toBe(settings(folder).replaceAll(`$HOME/${folder}/claude-hook.sh`, `${NEW}/claude-hook.sh`))
    const saved = [await m.backups(), await m.backups('.claude')]
    expect(saved.map(list => list.length)).toEqual([1, 1])
    expect(await m.read(saved[0]![0]!)).toBe(zshrc(folder))
    expect(await m.read(`.claude/${saved[1]![0]!}`)).toBe(settings(folder))

    expect(await m.run()).toBe(true)
    expect(await m.read('.zshrc')).toBe(zsh)
    expect(await m.read('.claude/settings.json')).toBe(claude)
    expect([await m.backups(), await m.backups('.claude')]).toEqual(saved)
  })

  it('knows a line that loads the hook directly, with or without quotes and a guard', async () => {
    const old = `$HOME/${BEFORE[2]!}/zsh-hook.zsh`
    const text = `source ${old}\n  . "${old}"  # mine\n[[ -r ${old} ]] && source ${old}\r\n`
    const m = await mac({ '.zshrc.local': text })
    expect(await m.run()).toBe(true)
    expect(await m.read('.zshrc.local')).toBe(text.replaceAll(old, `${NEW}/zsh-hook.zsh`))
  })

  it('writes through a link and leaves the link in its place', async () => {
    const m = await mac({ 'dotfiles/zshrc': zshrc(BEFORE[0]!) })
    await symlink(join(m.home, 'dotfiles', 'zshrc'), join(m.home, '.zshrc'))
    expect(await m.run()).toBe(true)
    expect((await lstat(join(m.home, '.zshrc'))).isSymbolicLink()).toBe(true)
    expect(await m.read('dotfiles/zshrc')).toContain(`${NEW}/zsh-hook.zsh`)
    expect(await m.backups()).toHaveLength(1)
    expect(await m.backups('dotfiles')).toEqual([])
  })

  const old = `$HOME/${BEFORE[0]!}`
  const oneHook = (text: string, event = 'Stop'): string => JSON.stringify({ hooks: { [event]: [group(text)] } })
  it.each<[string, string, string]>([
    ['another name for the file', '.zshrc', 'ZM_NATSUME_HOOK=$HOME/mine/other.zsh\n'],
    ['another folder', '.zshrc', 'source $HOME/mine/zsh-hook.zsh\n'],
    ['a condition of the owner', '.zshrc', `[[ -n $WORK ]] && source ${old}/zsh-hook.zsh\n`],
    ['two paths in one line', '.zshrc', `[[ -r ${old}/zsh-hook.zsh ]] && source $HOME/mine/zsh-hook.zsh\n`],
    ['a second command after it', '.zshrc', `source ${old}/zsh-hook.zsh; echo ok\n`],
    ['an extra word of the command', '.claude/settings.json', oneHook(`sh "${old}/claude-hook.sh" done --quiet`)],
    ['a command behind another one', '.claude/settings.json', oneHook(`nice sh "${old}/claude-hook.sh" done`)],
    ['the word of another event', '.claude/settings.json', oneHook(`sh "${old}/claude-hook.sh" start`)],
    ['an event that it never used', '.claude/settings.json', oneHook(`sh "${old}/claude-hook.sh" done`, 'PreToolUse')],
    ['a mention outside the hooks', '.claude/settings.json', JSON.stringify({ permissions: { allow: [`Bash(sh ${old}/claude-hook.sh done)`] } })],
    ['both the old and the new command', '.claude/settings.json', JSON.stringify({ hooks: { Stop: [group(`sh "${old}/claude-hook.sh" done`), group(`sh "${NEW}/claude-hook.sh" done`)] } })],
    ['a file that is not JSON', '.claude/settings.json', `{ "hooks": "${old}/claude-hook.sh"`],
  ])('stops at %s, and writes neither file', async (_label, name, text) => {
    // The other file has hooks that it knows: they must stay too.
    const other: Record<string, string> = name === '.zshrc' ? { '.claude/settings.json': settings(BEFORE[0]!) } : { '.zshrc': zshrc(BEFORE[0]!) }
    const m = await mac({ ...other, [name]: text })
    expect(await m.run()).toBe(false)
    expect(await m.read(name)).toBe(text)
    for (const [file, kept] of Object.entries(other))
      expect(await m.read(file)).toBe(kept)
    expect([...await m.backups(), ...(await m.backups('.claude'))]).toEqual([])
  })

  it('does nothing on a new machine, and creates no file', async () => {
    const m = await mac()
    expect(await m.run()).toBe(true)
    expect((await readdir(m.home)).sort()).toEqual(['natsume-airi-extension'])
  })

  it('leaves files without a hook of hers as they are', async () => {
    const files = { '.zshrc': 'autoload -Uz add-zsh-hook\nadd-zsh-hook precmd mine\n', '.claude/settings.json': '{"hooks":{"Stop":[]}}' }
    const m = await mac(files)
    expect(await m.run()).toBe(true)
    expect(await m.read('.zshrc')).toBe(files['.zshrc'])
    expect(await m.read('.claude/settings.json')).toBe(files['.claude/settings.json'])
    expect(await m.backups()).toEqual([])
  })

  it('only says what it would change in a dry run', async () => {
    const m = await mac({ '.zshrc': zshrc(BEFORE[0]!) })
    expect(await m.run({ dryRun: true })).toBe(true)
    expect(await m.read('.zshrc')).toBe(zshrc(BEFORE[0]!))
    expect(await m.backups()).toEqual([])
    expect(m.said.join('\n')).toContain('会换')
  })

  it('refuses a folder that is no checkout with the new hooks', async () => {
    const m = await mac({ '.zshrc': zshrc(BEFORE[0]!) })
    await rm(join(m.repo, '.git'), { recursive: true })
    expect(await m.run()).toBe(false)
    expect(await m.read('.zshrc')).toBe(zshrc(BEFORE[0]!))
  })
})

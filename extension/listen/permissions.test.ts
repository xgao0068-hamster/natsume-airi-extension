import type { Run } from './permissions'

import { describe, expect, it } from 'vitest'

import { nativeSource } from './native-source'
import { ListenPermissions, listenPermitted, parseStates, PERMISSION_TEXT } from './permissions'

const HELPER = '/home/user/natsume-permission'

function setup(states: Record<string, string> = { microphone: 'undetermined', input: 'denied', accessibility: 'denied' }) {
  const ran: string[] = []
  let changes = 0
  const run: Run = async (file, args) => {
    ran.push([file, ...args].join(' '))
    return { code: 0, stdout: `${JSON.stringify(states)}\n` }
  }
  const permissions = new ListenPermissions({ run, helper: HELPER, changed: () => changes++ })
  return { permissions, ran, states, changes: () => changes }
}

describe('the permissions of listening', () => {
  it('looks without asking', async () => {
    const { permissions, ran, changes } = setup()
    await permissions.refresh()
    expect(ran).toEqual([`${HELPER} status`])
    expect(changes()).toBe(1)
    expect(permissions.current()?.microphone).toBe('undetermined')
  })

  it('asks only for a button of the page', async () => {
    const { permissions, ran } = setup()
    expect(await permissions.onPage({ type: 'listenPermission', name: 'microphone', what: 'ask' })).toBe(true)
    expect(ran).toEqual([`${HELPER} ask microphone`, `${HELPER} status`])
    ran.length = 0
    expect(await permissions.onPage({ type: 'listenPermission', name: 'input', what: 'open' })).toBe(true)
    expect(ran[0]).toBe(`/usr/bin/open ${PERMISSION_TEXT.input.pane}`)
    ran.length = 0
    for (const message of [undefined, { type: 'set' }, { type: 'listenPermission', name: 'camera', what: 'ask' }, { type: 'listenPermission', name: 'input' }])
      expect(await permissions.onPage(message)).toBe(false)
    expect(ran).toEqual([])
  })

  it('says where to turn on what is not given', async () => {
    const { permissions } = setup({ microphone: 'granted', input: 'denied', accessibility: 'denied' })
    await permissions.refresh()
    const rows = permissions.rows()
    expect(rows[0]!.where).toBeUndefined()
    expect(rows[1]!.where).toContain('输入监控')
    expect(rows[2]!.where).toContain('AIRI')
  })

  it('leaves listen with Hammerspoon without the microphone or Input Monitoring', () => {
    expect(listenPermitted(undefined)).toBe(false)
    expect(listenPermitted({ microphone: 'granted', input: 'denied', accessibility: 'granted' })).toBe(false)
    expect(listenPermitted({ microphone: 'undetermined', input: 'granted', accessibility: 'granted' })).toBe(false)
    expect(listenPermitted({ microphone: 'granted', input: 'granted', accessibility: 'denied' })).toBe(true)
  })

  it('takes no half answer of the helper', () => {
    expect(parseStates('{"microphone":"granted"}')).toBeUndefined()
    expect(parseStates('not json')).toBeUndefined()
  })

  // Reads the sources: the programs run on a Mac only.
  it('has the questions of macOS in natsume-permission only', () => {
    const asks = /requestAccess\(|CGRequestListenEventAccess|AXTrustedCheckOptionPrompt|CGRequestPostEventAccess/
    expect(nativeSource('Permission.swift')).toMatch(asks)
    for (const name of ['Tip.swift', 'Speech.swift', 'Audio.swift', '../../watch/keys.swift'])
      expect(nativeSource(name)).not.toMatch(asks)
  })
})

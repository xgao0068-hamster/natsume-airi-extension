import type { Exec, ExecResult } from './shortcuts'

import { describe, expect, it } from 'vitest'

import { nodeExec } from './exec-node'
import { SHORTCUTS_BIN, ShortcutsError, isRunnableName, listShortcuts, runShortcut } from './shortcuts'

interface Call {
  file: string
  args: string[]
}

function fakeExec(result: Partial<ExecResult> = {}): { exec: Exec, calls: Call[] } {
  const calls: Call[] = []
  return {
    calls,
    exec: async (file, args) => {
      calls.push({ file, args: [...args] })
      return { code: 0, stdout: '', stderr: '', timedOut: false, ...result }
    },
  }
}

async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise
  }
  catch (error) {
    return (error as ShortcutsError).code
  }
  return undefined
}

describe('listShortcuts', () => {
  it('runs `shortcuts list` and reads one name per line', async () => {
    const { exec, calls } = fakeExec({ stdout: '早安\r\n\n晚安 流程\n  \nOpen "Quote"\n' })
    expect(await listShortcuts(exec)).toEqual(['早安', '晚安 流程', 'Open "Quote"'])
    expect(calls).toEqual([{ file: '/usr/bin/shortcuts', args: ['list'] }])
    expect(SHORTCUTS_BIN).toBe('/usr/bin/shortcuts')
  })

  it('fails when the program fails or runs too long', async () => {
    expect(await codeOf(listShortcuts(fakeExec({ code: 1 }).exec))).toBe('list-failed')
    expect(await codeOf(listShortcuts(fakeExec({ timedOut: true, code: null }).exec))).toBe('list-failed')
  })
})

describe('runShortcut: the name is one argument and goes through no shell', () => {
  const awkward = [
    '普通 名字',
    'with "double" quotes',
    'it\'s',
    '$(touch /tmp/pwned)',
    '`id`',
    '; rm -rf ~',
    'a && b || c | d > e',
    '*',
    '名字\\n',
    '${HOME}',
  ]

  it.each(awkward)('passes %s as the second argument and nothing else', async (name) => {
    const { exec, calls } = fakeExec()
    await runShortcut(exec, name)
    expect(calls).toEqual([{ file: '/usr/bin/shortcuts', args: ['run', name] }])
  })

  it('refuses a name that starts with a dash (it would be read as an option), is empty, too long, or has a control character', async () => {
    for (const name of ['-h', '--help', '-i x', '', '   ', 'x'.repeat(201), 'two\nlines', 'tab\there', 'nul\u0000x']) {
      const { exec, calls } = fakeExec()
      expect(await codeOf(runShortcut(exec, name))).toBe('bad-name')
      expect(calls).toHaveLength(0)
      expect(isRunnableName(name)).toBe(false)
    }
  })

  it('sends no input: there is no `--input-path` and no second name', async () => {
    const { exec, calls } = fakeExec()
    await runShortcut(exec, '早安')
    expect(calls[0]?.args).toEqual(['run', '早安'])
  })

  it('reports a failure and a timeout', async () => {
    expect(await codeOf(runShortcut(fakeExec({ code: 1 }).exec, '早安'))).toBe('run-failed')
    expect(await codeOf(runShortcut(fakeExec({ code: null, timedOut: true }).exec, '早安'))).toBe('timeout')
  })
})

describe('nodeExec on a real process', () => {
  it('passes arguments as they are, without a shell', async () => {
    const result = await nodeExec('/bin/echo', ['a; echo pwned', '$(id)', '`id`', '*'], { timeoutMs: 5000, maxBytes: 1000 })
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('a; echo pwned $(id) `id` *\n')
  })

  it('gives the process no standard input', async () => {
    // `cat` ends at once when its input is empty. With an open pipe it would wait until the timeout.
    const result = await nodeExec('/bin/cat', [], { timeoutMs: 3000, maxBytes: 1000 })
    expect(result.timedOut).toBe(false)
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('')
  })

  it('gives code null for a program that does not exist', async () => {
    const result = await nodeExec('/nonexistent/program', [], { timeoutMs: 1000, maxBytes: 1000 })
    expect(result.code).toBeNull()
  })
})

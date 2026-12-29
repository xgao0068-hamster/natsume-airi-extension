import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, it } from 'vitest'

import { nativeSource } from './native-source'

it.skipIf(process.platform !== 'darwin')('runs the native clipboard code against an in-memory board', () => {
  const source = nativeSource('Tip.swift')
  const commands = source.slice(source.indexOf('private struct Footer:'), source.indexOf('// MARK: - Colours and text'))
  const desk = source.slice(source.indexOf('private struct Target {'), source.indexOf('// MARK: - The lines of the input'))
  // Substitute both NSPasteboard and NSPasteboardItem. No helper process or system clipboard is used.
  const fixture = readFileSync(new URL('./clipboard-fixture.swift', import.meta.url), 'utf8')
  const input = fixture.replace('// Insert Desk here', () => commands + desk.replaceAll('NSPasteboard', 'FakeBoard'))
  expect(execFileSync('swift', ['-'], { input, encoding: 'utf8' }).trim()).toBe('ok')
}, 30000)

it.skipIf(process.platform !== 'darwin')('reaps the isolated reader and preserves a dedicated board on failure', () => {
  const source = nativeSource('Tip.swift')
  const commands = source.slice(source.indexOf('private struct Footer:'), source.indexOf('// MARK: - Colours and text'))
  const desk = source.slice(source.indexOf('private struct Target {'), source.indexOf('// MARK: - The lines of the input'))
  const name = `test.copy.${randomUUID()}`
  const board = `func testBoard() -> NSPasteboard { NSPasteboard(name: NSPasteboard.Name("${name}")) }\n`
  const isolated = desk.replaceAll('NSPasteboard.general', 'testBoard()')
    .replace('guard Thread.isMainThread else', 'simulate(testBoard())\n        guard Thread.isMainThread else')
  const fixture = readFileSync(new URL('./clipboard-process-fixture.swift', import.meta.url), 'utf8')
  const input = fixture.replace('// Insert Desk here', () => board + commands + isolated)
  expect(input).not.toContain('NSPasteboard.general')
  const dir = mkdtempSync(join(tmpdir(), 'copy-test-'))
  try {
    const program = join(dir, 'test-copy')
    execFileSync('swiftc', ['-', '-o', program], { input })
    const [milliseconds, result] = execFileSync(program, [], { encoding: 'utf8', timeout: 20000 }).trim().split('\n')
    console.info('Mean inline and isolated copy latency (ms)', milliseconds)
    expect(result).toBe('ok')
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 30000)

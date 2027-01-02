import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

import { nativeSource } from './native-source'

/** The native clipboard code with what it reads from the extension, put into a fixture. */
function program(fixture: string, change: (desk: string) => string): string {
  const source = nativeSource('Tip.swift')
  const commands = source.slice(source.indexOf('private struct Footer:'), source.indexOf('// MARK: - Colours and text'))
  const desk = source.slice(source.indexOf('private struct Target {'), source.indexOf('// MARK: - The lines of the input'))
  const text = readFileSync(new URL(fixture, import.meta.url), 'utf8')
  return text.replace('// Insert Desk here', () => commands + change(desk))
}

const run = (input: string): string => execFileSync('swift', ['-'], { input, encoding: 'utf8' }).trim()

it.skipIf(process.platform !== 'darwin')('runs the native clipboard code against an in-memory board', () => {
  // Substitute both NSPasteboard and NSPasteboardItem. The system clipboard is not used.
  const input = program('./clipboard-fixture.swift', desk => desk.replaceAll('NSPasteboard', 'FakeBoard'))
  expect(run(input)).toBe('ok')
}, 60000)

it.skipIf(process.platform !== 'darwin')('writes nothing for a panel that is cancelled, closed, replaced or expired', () => {
  const name = `test.copy.${randomUUID()}`
  const board = `func testBoard() -> NSPasteboard { NSPasteboard(name: NSPasteboard.Name("${name}")) }\n`
  const input = program('./clipboard-copy-fixture.swift', desk => board + desk.replaceAll('NSPasteboard.general', 'testBoard()'))
  expect(input).not.toContain('NSPasteboard.general')
  expect(run(input)).toBe('ok')
}, 60000)

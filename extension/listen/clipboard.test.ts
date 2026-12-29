import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { expect, it } from 'vitest'

import { nativeSource } from './native-source'

it.skipIf(process.platform !== 'darwin')('runs the native clipboard code against an in-memory board', () => {
  const source = nativeSource('Tip.swift')
  const desk = source.slice(source.indexOf('private struct Target {'), source.indexOf('// MARK: - The lines of the input'))
  // Substitute both NSPasteboard and NSPasteboardItem. No helper process or system clipboard is used.
  const fixture = readFileSync(new URL('./clipboard-fixture.swift', import.meta.url), 'utf8')
  const input = fixture.replace('// Insert Desk here', () => desk.replaceAll('NSPasteboard', 'FakeBoard'))
  expect(execFileSync('swift', ['-'], { input, encoding: 'utf8' }).trim()).toBe('ok')
}, 30000)

/** How `natsume-speech` keeps to the default microphone. The program runs on a Mac only: this reads its source. */
import { describe, expect, it } from 'vitest'

import { nativeSource } from './native-source'

const source = nativeSource('Speech.swift')

describe('the microphone of natsume-speech', () => {
  it('is wired again after a new default microphone, and after a new format', () => {
    expect(source).toContain('kAudioHardwarePropertyDefaultInputDevice')
    expect(source).toContain('self.reopenSoon("device")')
    expect(source).toContain('forName: .AVAudioEngineConfigurationChange')
    expect(source).toContain('self.reopenSoon("format")')
    expect(source).toMatch(/self\.closeEngine\(\)\s+emit\(\["reopen": why\]\)[\s\S]{0,200}try self\.openEngine\(\)/)
  })

  // To release an engine after a change of the device ended the program with SIGSEGV (PRO-1702).
  it('keeps one engine for as long as it runs: it never makes a second one or lets one go', () => {
    expect(source.match(/AVAudioEngine\(\)/g)).toHaveLength(1)
    expect(source).toContain('private lazy var engine = AVAudioEngine()')
    expect(source).not.toMatch(/engine = nil|engine\?\./)
    // The notification is asked for this engine, so the block has no need to hold what it names.
    expect(source).toContain('forName: .AVAudioEngineConfigurationChange, object: engine,')
    expect(source).not.toContain('note.object')
    expect(source).toMatch(/removeTap\(onBus: 0\)[\s\S]{0,40}engine\.stop\(\)\s+engine\.reset\(\)/)
    // Voice processing that is on is not set again.
    expect(source).toContain('!input.isVoiceProcessingEnabled')
  })

  it('waits without a default input: it says so, and neither ends nor fails', () => {
    const none = source.slice(source.indexOf('waiting = device == noDevice'), source.indexOf('let input = engine.inputNode'))
    expect(none).toContain('emit(["waiting": true])')
    expect(none).toContain('return')
    expect(none).not.toMatch(/exit\(|throw /)
  })
})

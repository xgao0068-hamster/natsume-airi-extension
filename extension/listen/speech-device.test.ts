/** How `natsume-speech` keeps to the default microphone. The program runs on a Mac only: this reads its source. */
import { describe, expect, it } from 'vitest'

import { nativeSource } from './native-source'

const source = nativeSource('Speech.swift')

describe('the microphone of natsume-speech', () => {
  it('gets a new engine after a new default microphone, and after a new format', () => {
    expect(source).toContain('kAudioHardwarePropertyDefaultInputDevice')
    expect(source).toContain('self.reopenSoon("device")')
    expect(source).toContain('forName: .AVAudioEngineConfigurationChange')
    expect(source).toContain('self.reopenSoon("format")')
    expect(source).toMatch(/self\.closeEngine\(\)\s+emit\(\["reopen": why\]\)[\s\S]{0,200}try self\.openEngine\(\)/)
    expect(source.match(/AVAudioEngine\(\)/g)).toHaveLength(1)
  })

  it('waits without a default input: it says so, and neither ends nor fails', () => {
    const none = source.slice(source.indexOf('waiting = device == noDevice'), source.indexOf('let engine = AVAudioEngine()'))
    expect(none).toContain('emit(["waiting": true])')
    expect(none).toContain('return')
    expect(none).not.toMatch(/exit\(|throw /)
  })
})

import { describe, expect, it, vi } from 'vitest'

import extension from './index'

describe('the entry', () => {
  it('has the shape that the host checks', () => {
    expect(extension.id).toBe('natsume')
    expect(typeof extension.setup).toBe('function')
  })

  it('does not throw into the host when Electron is not there, and says so in the log', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(() => extension.setup({})).not.toThrow()
      await vi.waitFor(() => {
        expect(warn.mock.calls.flat().join('\n')).toMatch(/not-in-electron|setup-failed/)
      })
    }
    finally {
      warn.mockRestore()
    }
  })
})

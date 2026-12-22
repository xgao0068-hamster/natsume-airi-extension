import { describe, expect, it } from 'vitest'

import { parseMediaSourceId } from './electron-adapter'

describe('the number of a window from its media source', () => {
  it('reads the number of the window server', () => {
    expect(parseMediaSourceId('window:4021:0')).toBe(4021)
    expect(parseMediaSourceId('window:7:12')).toBe(7)
  })

  it('takes anything else for no number', () => {
    for (const text of ['', 'screen:1:0', 'window:0:0', 'window:abc:0', 'window:12', 'window:12:0:1', 'window:99999999999:0', 'xwindow:5:0'])
      expect(parseMediaSourceId(text), text).toBeUndefined()
  })
})

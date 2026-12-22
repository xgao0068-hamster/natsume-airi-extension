import { describe, expect, it } from 'vitest'

import { resolveBodyOwner } from './body-owner'

const reading = (text: string) => async () => text
const failing = (code: string) => async () => {
  throw Object.assign(new Error('read failed'), { code })
}

describe('body owner', () => {
  it('opens the window only when the file says extension', async () => {
    expect(await resolveBodyOwner('/home/user/body-owner', reading('extension\n'))).toEqual({ openWindow: true, reason: 'extension' })
    expect(await resolveBodyOwner('/home/user/body-owner', reading('  extension  '))).toEqual({ openWindow: true, reason: 'extension' })
  })

  it('does not open the window when the file says hammerspoon', async () => {
    expect(await resolveBodyOwner('/home/user/body-owner', reading('hammerspoon\n'))).toEqual({ openWindow: false, reason: 'hammerspoon' })
  })

  it('treats a missing file as hammerspoon, the default', async () => {
    expect(await resolveBodyOwner('/home/user/body-owner', failing('ENOENT'))).toEqual({ openWindow: false, reason: 'missing' })
  })

  it('opens no window for a file that cannot be read, or has another value', async () => {
    expect(await resolveBodyOwner('/home/user/body-owner', failing('EACCES'))).toEqual({ openWindow: false, reason: 'unreadable' })
    expect(await resolveBodyOwner('/home/user/body-owner', reading('Extension'))).toEqual({ openWindow: false, reason: 'unknown-value' })
    expect(await resolveBodyOwner('/home/user/body-owner', reading(''))).toEqual({ openWindow: false, reason: 'unknown-value' })
    expect(await resolveBodyOwner('/home/user/body-owner', reading(`extension${' '.repeat(100)}`))).toEqual({ openWindow: false, reason: 'unknown-value' })
  })
})

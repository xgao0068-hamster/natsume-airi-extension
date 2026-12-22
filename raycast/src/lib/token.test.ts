import { describe, expect, it, vi } from 'vitest'

import { AskError } from './errors'
import { resolveToken } from './token'

const CONFIG_TOKEN = 'config-token-aaaa1111'
const PREFERENCE_TOKEN = 'pref-token-bbbb2222'

function config(value: Record<string, unknown>): () => Promise<string> {
  return async () => JSON.stringify(value)
}

async function code(promise: Promise<unknown>): Promise<AskError> {
  try {
    await promise
  }
  catch (error) {
    return error as AskError
  }
  throw new Error('it did not fail')
}

describe('resolveToken', () => {
  it('uses a token that is filled in the preferences, and never reads the official config then', async () => {
    const readConfigText = vi.fn(config({ authToken: CONFIG_TOKEN, hostname: '127.0.0.1', tlsConfig: null }))
    const result = await resolveToken({ readConfigText, preferenceToken: ` ${PREFERENCE_TOKEN} ` })
    expect(result).toEqual({ token: PREFERENCE_TOKEN, source: 'preference' })
    expect(readConfigText).not.toHaveBeenCalled()
  })

  it('reads the token of the official config when the preference is empty', async () => {
    for (const preferenceToken of [undefined, '', '   ']) {
      const result = await resolveToken({ readConfigText: config({ authToken: `  ${CONFIG_TOKEN}  `, hostname: '127.0.0.1', tlsConfig: null }), preferenceToken })
      expect(result).toEqual({ token: CONFIG_TOKEN, source: 'config' })
    }
  })

  it('says there is no token when the preference is empty and the config has none', async () => {
    const cases: Array<() => Promise<string>> = [
      async () => {
        throw new Error('ENOENT')
      },
      async () => 'not json',
      async () => '[]',
      async () => '{}',
      config({ authToken: '   ' }),
      config({ hostname: '127.0.0.1' }),
      config({ authToken: 42 }),
    ]
    for (const readConfigText of cases) {
      for (const preferenceToken of [undefined, '  '])
        expect((await code(resolveToken({ readConfigText, preferenceToken }))).code).toBe('no-token')
    }
  })

  it('refuses a config with TLS', async () => {
    const error = await code(resolveToken({
      readConfigText: config({ authToken: CONFIG_TOKEN, tlsConfig: { cert: 'x', key: 'y' } }),
      preferenceToken: undefined,
    }))
    expect(error.code).toBe('unsupported-config')
  })

  it('refuses a config that listens on an address that is not a loopback address', async () => {
    for (const hostname of ['192.0.2.10', 'example.com', '10.0.0.5']) {
      const error = await code(resolveToken({ readConfigText: config({ authToken: CONFIG_TOKEN, hostname }), preferenceToken: undefined }))
      expect(error.code).toBe('unsupported-config')
    }
  })

  it('takes the loopback names and the wildcard (the command always connects to 127.0.0.1)', async () => {
    for (const hostname of ['127.0.0.1', 'localhost', 'LOCALHOST', '::1', '0.0.0.0', '']) {
      const result = await resolveToken({ readConfigText: config({ authToken: CONFIG_TOKEN, hostname }), preferenceToken: undefined })
      expect(result.token).toBe(CONFIG_TOKEN)
    }
  })

  it('has no token in an error text', async () => {
    const errors = [
      await code(resolveToken({ readConfigText: config({ authToken: CONFIG_TOKEN, tlsConfig: {} }), preferenceToken: undefined })),
      await code(resolveToken({ readConfigText: config({ authToken: CONFIG_TOKEN, hostname: '192.0.2.1' }), preferenceToken: undefined })),
    ]
    for (const error of errors)
      expect(error.message).not.toContain(CONFIG_TOKEN)
  })
})

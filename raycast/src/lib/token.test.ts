import { describe, expect, it } from 'vitest'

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
  it('reads the token of the official config first', async () => {
    const result = await resolveToken({
      readConfigText: config({ authToken: `  ${CONFIG_TOKEN}  `, hostname: '127.0.0.1', tlsConfig: null }),
      preferenceToken: PREFERENCE_TOKEN,
    })
    expect(result).toEqual({ token: CONFIG_TOKEN, source: 'config' })
  })

  it('uses the preference only when the config cannot be read', async () => {
    const cases: Array<() => Promise<string>> = [
      async () => {
        throw new Error('ENOENT')
      },
      async () => 'not json',
      async () => '[]',
      config({ authToken: '   ' }),
      config({ hostname: '127.0.0.1' }),
      config({ authToken: 42 }),
    ]
    for (const readConfigText of cases)
      expect(await resolveToken({ readConfigText, preferenceToken: ` ${PREFERENCE_TOKEN} ` })).toEqual({ token: PREFERENCE_TOKEN, source: 'preference' })
  })

  it('says there is no token when neither source has one', async () => {
    const error = await code(resolveToken({ readConfigText: async () => '{}', preferenceToken: '  ' }))
    expect(error.code).toBe('no-token')
    const missing = await code(resolveToken({ readConfigText: async () => '{}', preferenceToken: undefined }))
    expect(missing.code).toBe('no-token')
  })

  it('refuses a config with TLS, also when a preference token is set', async () => {
    const error = await code(resolveToken({
      readConfigText: config({ authToken: CONFIG_TOKEN, tlsConfig: { cert: 'x', key: 'y' } }),
      preferenceToken: PREFERENCE_TOKEN,
    }))
    expect(error.code).toBe('unsupported-config')
  })

  it('refuses a config that listens on an address that is not a loopback address', async () => {
    for (const hostname of ['192.0.2.10', 'example.com', '10.0.0.5']) {
      const error = await code(resolveToken({ readConfigText: config({ authToken: CONFIG_TOKEN, hostname }), preferenceToken: PREFERENCE_TOKEN }))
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
      await code(resolveToken({ readConfigText: config({ authToken: CONFIG_TOKEN, tlsConfig: {} }), preferenceToken: PREFERENCE_TOKEN })),
      await code(resolveToken({ readConfigText: config({ authToken: CONFIG_TOKEN, hostname: '192.0.2.1' }), preferenceToken: PREFERENCE_TOKEN })),
    ]
    for (const error of errors) {
      expect(error.message).not.toContain(CONFIG_TOKEN)
      expect(error.message).not.toContain(PREFERENCE_TOKEN)
    }
  })
})

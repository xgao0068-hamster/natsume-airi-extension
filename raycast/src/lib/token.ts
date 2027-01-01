import { AskError } from './errors'

/**
 * Finds the token of the official channel.
 *
 * The official app keeps it in `server-channel-config.json` in its user data folder. A token that is
 * filled in the preferences (a password field) is used instead, and then the file is not read, so the
 * command can ask an AIRI that has another profile. With an empty preference the file is read. The
 * token is never logged, never put in an error text, and never shown.
 */

export const OFFICIAL_USER_DATA_FOLDER = 'ai.moeru.airi'
/** The bundle id of the official app, to open it. */
export const OFFICIAL_BUNDLE_ID = 'ai.moeru.airi'
export const OFFICIAL_CONFIG_FILE = 'server-channel-config.json'

/** The hosts that the official server may listen on and that are reached through `127.0.0.1`. */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]', '0.0.0.0', '::'])

export interface TokenSource {
  token: string
  source: 'config' | 'preference'
}

export interface TokenDeps {
  /** Reads the text of the config file of the official app. It may reject. */
  readConfigText: () => Promise<string>
  /** The token of the preferences, or an empty text. */
  preferenceToken: string | undefined
}

type ConfigReading
  = | { kind: 'token', token: string }
    | { kind: 'unreadable' }
    | { kind: 'unsupported' }

function readConfig(text: string): ConfigReading {
  let value: unknown
  try {
    value = JSON.parse(text)
  }
  catch {
    return { kind: 'unreadable' }
  }
  if (typeof value !== 'object' || value === null)
    return { kind: 'unreadable' }
  const config = value as Record<string, unknown>
  // The command speaks `ws://` to the loopback interface only.
  if (config.tlsConfig !== undefined && config.tlsConfig !== null)
    return { kind: 'unsupported' }
  if (typeof config.hostname === 'string' && config.hostname.trim() !== '' && !LOOPBACK_HOSTS.has(config.hostname.trim().toLowerCase()))
    return { kind: 'unsupported' }
  if (typeof config.authToken !== 'string' || config.authToken.trim() === '')
    return { kind: 'unreadable' }
  return { kind: 'token', token: config.authToken.trim() }
}

export async function resolveToken(deps: TokenDeps): Promise<TokenSource> {
  const preference = deps.preferenceToken?.trim() ?? ''
  if (preference !== '')
    return { token: preference, source: 'preference' }
  let reading: ConfigReading = { kind: 'unreadable' }
  try {
    reading = readConfig(await deps.readConfigText())
  }
  catch {
    reading = { kind: 'unreadable' }
  }
  if (reading.kind === 'token')
    return { token: reading.token, source: 'config' }
  if (reading.kind === 'unsupported')
    throw new AskError('unsupported-config')
  throw new AskError('no-token')
}

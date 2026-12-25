/**
 * The keys of the services in the login keychain: the same entries as `core/keychain.lua`. A key never goes to
 * the page, to a log, or onto a command line. It is typed into a dialog of the system.
 */
import type { KeyName } from './panel'

import { KEY_SERVICES } from './panel'

const ACCOUNT = 'hammerspoon'
const TEST_URLS: Readonly<Record<KeyName, string>> = {
  fish: 'https://api.fish.audio/wallet/self/api-credit',
  deepseek: 'https://api.deepseek.com/models',
  soniox: 'https://api.soniox.com/v1/models',
}

export interface RunResult { code: number, stdout: string }
export type Run = (file: string, args: readonly string[], input?: string) => Promise<RunResult>
export type Get = (url: string, headers: Record<string, string>) => Promise<number>

const find = (name: KeyName): string[] => ['find-generic-password', '-s', KEY_SERVICES[name], '-a', ACCOUNT]

/** Only whether the entry is there: without `-w` the key is not read. `undefined`: the keychain does not say. */
export async function keyStored(run: Run, name: KeyName): Promise<boolean | undefined> {
  const { code } = await run('/usr/bin/security', find(name))
  return code === 0 ? true : code === 44 ? false : undefined
}

async function readKey(run: Run, name: KeyName): Promise<string | undefined> {
  const out = await run('/usr/bin/security', [...find(name), '-w'])
  return out.code === 0 ? out.stdout.trim() || undefined : undefined
}

/** A key is printable ASCII without spaces, quotes, or a backslash: more would break the command of `security -i`. */
export function cleanKey(text: string): { ok: true, key: string } | { ok: false, why: string } {
  const key = text.trim()
  if (key === '')
    return { ok: false, why: '框里是空的' }
  if (key.length > 512)
    return { ok: false, why: '太长了，不像密钥' }
  if (!/^[\x21-\x7E]+$/.test(key) || /["'\\]/.test(key))
    return { ok: false, why: '里面有空格、引号或换行，不像密钥（只粘贴密钥本身）' }
  return { ok: true, key }
}

/** Asks for a key with a hidden field and stores it. `undefined`: you cancelled. */
export async function promptKey(run: Run, name: KeyName): Promise<{ ok: boolean, note: string } | undefined> {
  const script = `text returned of (display dialog "粘贴 ${KEY_SERVICES[name]} 的密钥，只存进这台 Mac 的登录钥匙串。" default answer "" with hidden answer buttons {"取消", "存"} default button "存" cancel button "取消" with title "夏目设置")`
  const asked = await run('/usr/bin/osascript', ['-e', script])
  if (asked.code !== 0)
    return undefined
  const clean = cleanKey(asked.stdout)
  if (!clean.ok)
    return { ok: false, note: clean.why }
  await run('/usr/bin/security', ['-i'], `add-generic-password -U -s "${KEY_SERVICES[name]}" -a "${ACCOUNT}" -w "${clean.key}"\n`)
  // `security -i` may answer 0 for a command that failed, so the key is read back.
  return await readKey(run, name) === clean.key
    ? { ok: true, note: '存好了' }
    : { ok: false, note: '存完读回来对不上（钥匙串可能锁着，或拒绝了访问）' }
}

/** Sends the key to its own service, and looks only at the status of the answer. */
export async function testKey(run: Run, get: Get, name: KeyName): Promise<'ok' | 'bad' | 'net'> {
  const key = await readKey(run, name)
  if (key === undefined)
    return 'bad'
  try {
    const status = await get(TEST_URLS[name], { Authorization: `Bearer ${key}` })
    return status >= 200 && status < 300 ? 'ok' : 'bad'
  }
  catch {
    return 'net'
  }
}

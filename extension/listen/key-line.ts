/** The lines of `natsume-keys` about the right ⌥ key. It sends them after `talk on` on its input. */
export type TalkLine = { permission: boolean } | { talk: 'down' | 'up' | 'other' }

export const TALK_ON = 'talk on'

export function parseTalkLine(line: string): TalkLine | undefined {
  let value: { permission?: unknown, talk?: unknown } | null
  try {
    value = JSON.parse(line) as typeof value
  }
  catch {
    return undefined
  }
  if (typeof value?.permission === 'boolean')
    return { permission: value.permission }
  const talk = value?.talk
  return talk === 'down' || talk === 'up' || talk === 'other' ? { talk } : undefined
}

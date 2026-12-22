import type { Stats } from 'node:fs'

import { lstat } from 'node:fs/promises'

export function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT'
}

/** `lstat` that returns `undefined` for a path that does not exist. A symbolic link is not followed. */
export async function lstatOrUndefined(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path)
  }
  catch (error) {
    if (isMissing(error))
      return undefined
    throw error
  }
}

/** Expands a leading `~/` to the home directory. Other paths stay as they are. */
export function expandHome(path: string, home: string): string {
  if (path === '~')
    return home
  if (path.startsWith('~/'))
    return `${home}/${path.slice(2)}`
  return path
}

/**
 * Picks an expression of a model for a name that the main layer sends.
 *
 * The names in `model3.json` are Chinese, for example the name of the smile is the word for smile.
 * The files are named by an English key: `natsume_front.smile.exp3.json`. The main layer sends the
 * English key, so the stage matches the key of the file first and the name of the entry second.
 */

export interface ExpressionReference {
  /** The name in `model3.json`. */
  name: string
  /** The file in `model3.json`. */
  file: string
}

export type ExpressionChoice
  = | { kind: 'neutral' }
    | { kind: 'index', index: number }
    | { kind: 'missing' }

/** How long an expression stays before the face goes back to neutral, in milliseconds. */
export const EXPRESSION_HOLD_MS = 8000

const neutralNames = new Set(['neutral', 'default', 'none', 'normal', 'reset'])

/** Names that other parts of the desktop use for the same face. */
const aliases: Readonly<Record<string, string>> = Object.freeze({
  happy: 'smile',
  surprise: 'surprised',
  tired: 'sleepy',
  sleep: 'sleepy',
  mad: 'angry',
  blush: 'shy',
})

const fileKeyPattern = /\.([a-z0-9_-]+)\.exp3\.json$/i

/** The English key in the file name of an expression, or `undefined` when the file has none. */
export function expressionKeyOfFile(file: string): string | undefined {
  const match = fileKeyPattern.exec(file)
  return match?.[1]?.toLowerCase()
}

export function chooseExpression(references: readonly ExpressionReference[], requested: string): ExpressionChoice {
  const wanted = requested.trim().toLowerCase()
  if (wanted === '' || neutralNames.has(wanted))
    return { kind: 'neutral' }

  const key = aliases[wanted] ?? wanted
  let index = references.findIndex(reference => expressionKeyOfFile(reference.file) === key)
  if (index < 0)
    index = references.findIndex(reference => reference.name.trim().toLowerCase() === wanted)
  return index < 0 ? { kind: 'missing' } : { kind: 'index', index }
}

/**
 * What a request for a face changes on the direction that shows. `name` is the face that she has from now on,
 * and `undefined` is the plain face. The result is `undefined` when the direction does not have the face:
 * then nothing changes, and the library is not called.
 */
export function requestedFace(references: readonly ExpressionReference[], requested: string): { name: string | undefined } | undefined {
  const choice = chooseExpression(references, requested)
  if (choice.kind === 'missing')
    return undefined
  return { name: choice.kind === 'neutral' ? undefined : requested }
}

/** The expression that a direction shows for the face that she has, or `undefined` for the plain face. */
export function faceIndex(references: readonly ExpressionReference[], name: string | undefined): number | undefined {
  const choice = name === undefined ? undefined : chooseExpression(references, name)
  return choice?.kind === 'index' ? choice.index : undefined
}

/**
 * The lines of the text on the panel "听写待插入" (`tip.lua`, `layoutLines`): they are laid out by their
 * measured width, so that the panel is as high as what is drawn.
 */

/** Marks that do not start a line. The character before them goes down with them. */
const NO_LINE_START = new Set('，。、；：！？）」』》〉】”’…,.;:!?)]}%')
const trimSpaces = (text: string): string => text.replace(/^ +/, '').replace(/ +$/, '')

export type Measure = (text: string) => number

/** Cuts from the end until it fits with "…". */
export function clipText(text: string, room: number, measure: Measure): string {
  if (measure(text) <= room)
    return text
  const chars = [...text]
  let low = 0
  let high = chars.length
  while (low < high) {
    const middle = Math.floor((low + high + 1) / 2)
    if (measure(`${chars.slice(0, middle).join('')}…`) <= room)
      low = middle
    else
      high = middle - 1
  }
  return `${chars.slice(0, low).join('')}…`
}

/**
 * Breaks a text into at most `maxLines` lines. A word of Latin letters or digits is not split, unless it is
 * wider than a line. What does not fit is cut at the end of the last line.
 */
export function layoutLines(text: string, room: number, maxLines: number, measure: Measure): string[] {
  const units = text.match(/[A-Za-z0-9']+|[\s\S]/gu) ?? []
  const lines: string[] = []
  let line = ''
  let count = 0
  /** The last line before its spaces were trimmed. */
  let lastRaw = ''
  const push = (): void => {
    lastRaw = line
    lines.push(trimSpaces(line))
    line = ''
    count = 0
  }
  let i = 0
  while (i < units.length) {
    const unit = units[i]!
    if (line === '' && unit === ' ') {
      i += 1
    }
    else if (measure(line + unit) <= room) {
      line += unit
      count += 1
      i += 1
    }
    else if (line === '') {
      let cut = ''
      for (const char of unit) {
        if (cut !== '' && measure(cut + char) > room)
          break
        cut += char
      }
      line = cut
      units[i] = unit.slice(cut.length)
      if (units[i] === '')
        i += 1
      push()
    }
    else {
      const previous = units[i - 1]!
      if (NO_LINE_START.has(unit) && count > 1 && previous !== ' ') {
        line = line.slice(0, -previous.length)
        i -= 1
      }
      push()
    }
    if (lines.length === maxLines)
      break
  }
  if (line !== '' && lines.length < maxLines)
    push()
  if (i < units.length)
    lines[lines.length - 1] = clipText(trimSpaces(lastRaw + units.slice(i).join('')), room, measure)
  return lines.length > 0 ? lines : ['']
}

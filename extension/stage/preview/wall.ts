/**
 * Every face that smiles, each in a stage of its own at the size of the window, so that one picture shows them
 * side by side (PRO-1347). For development only.
 *
 *   /?wall          the first six
 *   /?wall=2        the next six, and `=3` the rest
 *   &scale=1        at full size; the default is 0.75
 *   &degrees=45     turned, as `facing.set` takes it
 *
 * The list is written out here, and not read from the tables, so that this folder can be laid over an older
 * checkout for the picture from before.
 */

import type { StageInbound } from '../../shared/messages'
import type { FaceName } from '../../shared/performances'

import { FACES } from '../src/performance-data'

const SMILING: readonly FaceName[] = [
  'smile',
  'bliss',
  'relieved',
  'expectant',
  'smug',
  'mischief',
  'wink',
  'catSmile',
  'catSmug',
  'catGiggle',
  'catPlead',
  'tongueOut',
  'starEyes',
  'heartEyes',
]

const PER_PAGE = 6
/** The design size of the stage window. */
const WIDTH = 432
const HEIGHT = 624
/** A face is asked for again this often, so that it stays. A stage that is not ready yet drops the message. */
const RENEW_MS = 1500

/** Puts the wall in place of the preview, when the address asks for it. */
export function showWall(): void {
  const query = new URLSearchParams(window.location.search)
  if (!query.has('wall'))
    return
  const pages = Math.ceil(SMILING.length / PER_PAGE)
  const page = Math.max(1, Math.min(pages, Number(query.get('wall')) || 1))
  const scale = Number(query.get('scale')) || 0.75
  const degrees = Number(query.get('degrees')) || 0

  const wall = document.createElement('div')
  wall.id = 'wall'
  wall.style.gridTemplateColumns = `repeat(3, ${WIDTH * scale}px)`
  for (const name of SMILING.slice((page - 1) * PER_PAGE, page * PER_PAGE)) {
    const figure = document.createElement('figure')
    const box = document.createElement('div')
    box.style.width = `${WIDTH * scale}px`
    box.style.height = `${HEIGHT * scale}px`
    const frame = document.createElement('iframe')
    frame.src = '/stage/index.html'
    frame.title = FACES[name].label
    frame.style.width = `${WIDTH}px`
    frame.style.height = `${HEIGHT}px`
    frame.style.transform = `scale(${scale})`
    const caption = document.createElement('figcaption')
    caption.textContent = `${FACES[name].label}（${name}）`
    box.append(frame)
    figure.append(box, caption)
    wall.append(figure)

    const send = (message: StageInbound): void => frame.contentWindow?.postMessage(message, window.location.origin)
    window.setInterval(() => {
      send({ v: 1, type: 'facing.set', degrees })
      send({ v: 1, type: 'expression.set', name, holdMs: RENEW_MS * 3 })
    }, RENEW_MS)
  }
  document.body.className = 'wall'
  document.body.replaceChildren(wall)
}

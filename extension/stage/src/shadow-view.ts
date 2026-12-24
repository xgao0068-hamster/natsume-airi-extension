/**
 * The contact shadow on the page: one soft ellipse behind her, over the board of the seat. The rules are in
 * `shadow.ts`. It has no unit test, because it needs a page. The page puts its place with the style
 * properties, because the policy does not allow a style attribute.
 */

import type { Shadow } from './shadow'

export class ShadowView {
  private last = ''

  constructor(private readonly element: HTMLElement) {}

  draw(shadow: Shadow | undefined): void {
    const next = shadow
      ? [
          shadow.width.toFixed(1),
          shadow.height.toFixed(1),
          (shadow.x - shadow.width / 2).toFixed(1),
          (shadow.y - shadow.height / 2).toFixed(1),
          shadow.angle.toFixed(3),
          shadow.opacity.toFixed(2),
        ].join(' ')
      : ''
    // Nothing is written while nothing changes, so that the page does not compose a new picture for it.
    if (next === this.last)
      return
    this.last = next
    const style = this.element.style
    if (!next) {
      style.opacity = '0'
      return
    }
    const [width, height, left, top, angle, opacity] = next.split(' ')
    style.width = `${width}px`
    style.height = `${height}px`
    style.transform = `translate(${left}px, ${top}px) rotate(${angle}rad)`
    style.opacity = opacity!
  }
}

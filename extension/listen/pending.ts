/**
 * The panel "听写待插入" (`tip.lua`, `pendingShow`): the dictated text that was not pasted, with 复制 and
 * 取消. It goes after 30 s, or 1.6 s after a copy. It takes no key: Return and Escape go to the application
 * in front. The helper draws it in a panel that does not take the focus.
 */
import type { Scheduler } from '../watch/say'
import type { TalkConfig } from './talk-config'

import { layoutLines } from './layout'

export const PENDING_WIDTH = 400
export const PENDING_LINES = 3
/** The body text starts at 58 and ends 18 before the edge. */
export const PENDING_ROOM = PENDING_WIDTH - 58 - 18
/** The widths when the helper does not say them: a Chinese character and another one, in points. */
const GUESSED_WIDTHS = { wide: 14, narrow: 8 }
/** More than three lines can ever hold, so the rest is not measured. */
const MEASURED_CHARS = 400

/** Frame, header, line, text, line, footer, frame. */
export function pendingHeight(rows: number): number {
  return 2 + 40 + 1 + 11 + rows * 20 + 12 + 1 + 40 + 2
}

export interface PendingDrawing {
  panel: number
  /** The field that the helper remembered: the header names its application. */
  target?: number
  rows: string[]
  height: number
  footer: { text: string, tone: 'muted' | 'plain' | 'error' }
  buttons: boolean
}

export interface PendingView {
  /** The width of each character in the body font, in points. */
  measure: (chars: string[]) => Promise<number[]>
  draw: (drawing: PendingDrawing) => void
  close: (fade: boolean) => void
}

export interface PendingDeps {
  view: PendingView
  time: Scheduler
  config: () => TalkConfig
  /** A normal copy, which the clipboard history keeps. `false`: it could not be written. */
  copy: (text: string, panel: number, expires: number) => Promise<boolean>
  log: (event: string, fields: Record<string, unknown>) => void
}

interface Panel {
  text: string
  drawing: PendingDrawing
  expires: number
  copying: boolean
  copied: boolean
  stop?: () => void
}

export class PendingPanel {
  private readonly deps: PendingDeps
  private panel: Panel | undefined
  private sequence = 0

  constructor(deps: PendingDeps) {
    this.deps = deps
  }

  /** What is on the screen now. */
  current(): Readonly<Panel> | undefined {
    return this.panel
  }

  async show(text: string, options: { target?: number, reason: string }): Promise<void> {
    this.close(false)
    const id = ++this.sequence
    // Line breaks and runs of spaces show as one space. The copy has the text as it is.
    const flat = [...text.replace(/\s+/g, ' ')].slice(0, MEASURED_CHARS)
    const chars = [...new Set([...flat, '…'])]
    // The text must not be lost with a helper that does not answer: the panel is then laid out by guess.
    const widths = await this.deps.view.measure(chars)
      .catch(() => chars.map(char => (char.codePointAt(0)! > 0x2E7F ? GUESSED_WIDTHS.wide : GUESSED_WIDTHS.narrow)))
    if (id !== this.sequence)
      return
    const widthOf = new Map(chars.map((char, index) => [char, widths[index] ?? 0]))
    const measure = (line: string): number => Math.ceil([...line].reduce((sum, char) => sum + (widthOf.get(char) ?? 0), 0))
    const rows = layoutLines(flat.join(''), PENDING_ROOM, PENDING_LINES, measure)
    const drawing: PendingDrawing = { panel: id, target: options.target, rows, height: pendingHeight(rows.length), footer: { text: options.reason, tone: 'muted' }, buttons: true }
    const hold = this.deps.config().pendingHold
    const panel: Panel = { text, drawing, copied: false, copying: false, expires: this.deps.time.now() + hold }
    this.panel = panel
    this.closeAfter(panel, hold)
    this.deps.view.draw(drawing)
  }

  /** A click on a button of the panel `id`. */
  async choose(id: number, button: 'copy' | 'cancel'): Promise<void> {
    const panel = this.panel
    if (!panel || panel.drawing.panel !== id || panel.copied)
      return
    if (button === 'cancel') {
      this.close(true)
      return
    }
    if (panel.copying || this.deps.time.now() >= panel.expires)
      return
    panel.copying = true
    const done = await this.deps.copy(panel.text, id, panel.expires).catch(() => false)
    panel.copying = false
    if (this.panel !== panel || this.deps.time.now() >= panel.expires)
      return
    if (!done) {
      // It stays, and its time runs on.
      this.redraw(panel, { text: '暂时写不了剪贴板，可以再点复制', tone: 'error' }, true)
      return
    }
    panel.copied = true
    this.redraw(panel, { text: '已复制，请在目标输入框粘贴', tone: 'plain' }, false)
    this.closeAfter(panel, this.deps.config().pendingCopiedHold)
  }

  close(fade: boolean): void {
    // A panel that is still being measured does not come.
    this.sequence += 1
    const panel = this.panel
    if (!panel)
      return
    this.panel = undefined
    panel.stop?.()
    this.deps.view.close(fade)
  }

  /** The helper is gone, and the panel with it. */
  lost(): void {
    this.sequence += 1
    this.panel?.stop?.()
    this.panel = undefined
  }

  private closeAfter(panel: Panel, seconds: number): void {
    panel.stop?.()
    panel.stop = this.deps.time.after(seconds, () => {
      panel.stop = undefined
      if (this.panel === panel)
        this.close(true)
    })
  }

  private redraw(panel: Panel, footer: PendingDrawing['footer'], buttons: boolean): void {
    panel.drawing = { ...panel.drawing, footer, buttons }
    this.deps.view.draw(panel.drawing)
  }
}

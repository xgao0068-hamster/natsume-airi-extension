/** The colours, sizes, and fonts of the tip, from the design tokens that `tip.lua` reads. */
import tokens from '../../design/tokens.json'

export function tipTheme() {
  const color = tokens.color.dark
  const font = tokens.font.ui.candidates[tokens.font.ui.chosen as keyof typeof tokens.font.ui.candidates]
  return {
    bg: color.bg,
    fg: color.fg,
    muted: color.muted,
    rule: color.rule,
    line: color.line,
    accent: color.accent,
    block: color['accent-block'],
    onAccent: color['on-accent'],
    error: color.error,
    body: tokens.size.body,
    small: tokens.size['label-zh'],
    latin: font.latin,
    cjk: font.cjk,
    fadeIn: tokens.motion.in,
    fadeOut: tokens.motion.out,
  }
}

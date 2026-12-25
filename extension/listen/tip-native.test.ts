/**
 * What `tip.lua` set on its canvases and `natsume-tip` sets on its panels. These read the source: they hold
 * it to the rule, and only a Mac shows that it works.
 */
import { describe, expect, it } from 'vitest'

import { nativeSource } from './native-source'

const source = nativeSource('Tip.swift')

describe('the panels of natsume-tip', () => {
  it('are above other windows, on every desktop and full screen, and take no focus', () => {
    expect(source).toContain('styleMask: [.borderless, .nonactivatingPanel]')
    expect(source).toContain('panel.level = .popUpMenu')
    expect(source).toContain('[.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]')
    expect(source).not.toMatch(/activate\(ignoringOtherApps|makeKeyAndOrderFront/)
  })

  it('name the application of the dictation, and have one main button', () => {
    expect(source).toContain('type.text("听写待插入"')
    expect(source).toContain('[("copy", "复制", true), ("cancel", "取消", false)]')
  })

  it('count a click that goes down and up on the same button', () => {
    expect(source).toContain('down == name')
    expect(source).not.toMatch(/\.leftMouse(?:Down|Up)/)
  })

  it('stay inside the screen', () => {
    expect(source).toContain('max(visible.minX + 4, min(mouse.x + 16, visible.maxX - width - 4))')
    expect(source).toContain('max(visible.minY + 4, min(mouse.y - 20 - height, visible.maxY - height - 4))')
  })

  it('take Escape and Return only while a preview shows', () => {
    expect(source.match(/takeKeys\(\)/g)).toHaveLength(2)
    expect(source).toContain('kind = "preview"\n        takeKeys()')
    expect(source).toContain('releaseKeys()\n        panel?.orderOut(nil)')
  })
})

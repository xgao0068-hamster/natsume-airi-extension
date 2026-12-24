/**
 * The drawings of the comic marks. Each one is a set of paths, with no image and no font. They share one
 * look: thick lines, bright colors, a white rim and, for a filled shape, a dark edge inside the rim, so a
 * mark reads on a light ground and on a dark one.
 *
 * A mark is drawn around the origin in a box of 100 units, and `size` is the side of that box in points.
 */

import type { SymbolName } from '../../shared/performances'

/** What the drawings need of a 2D context. */
export type MarkContext = Pick<
  CanvasRenderingContext2D,
  | 'save' | 'restore' | 'translate' | 'rotate' | 'scale'
  | 'beginPath' | 'closePath' | 'moveTo' | 'lineTo' | 'quadraticCurveTo' | 'bezierCurveTo' | 'arc' | 'ellipse'
  | 'fill' | 'stroke'
  | 'fillStyle' | 'strokeStyle' | 'lineWidth' | 'lineCap' | 'lineJoin'
>

export const RIM = '#ffffff'
const EDGE = '#3a2036'
const RED = '#ee2b3b'
const BLUE = '#35aef2'
const YELLOW = '#ffcc1f'
const ORANGE = '#f7890c'
const PINK = '#ff4f8b'
const PURPLE = '#8a4df0'
const INDIGO = '#4d5be8'
const GREEN = '#0fb981'
const GRAY = '#5d6472'
const CLOUD = '#e4f1ff'

/** A filled shape: the white rim, the dark edge inside it, and the color. */
function shape(ctx: MarkContext, color: string, path: () => void): void {
  ctx.beginPath()
  path()
  ctx.strokeStyle = RIM
  ctx.lineWidth = 17
  ctx.stroke()
  ctx.strokeStyle = EDGE
  ctx.lineWidth = 6
  ctx.stroke()
  ctx.fillStyle = color
  ctx.fill()
}

/** A thick line with a white rim. */
function line(ctx: MarkContext, color: string, width: number, path: () => void): void {
  ctx.beginPath()
  path()
  ctx.strokeStyle = RIM
  ctx.lineWidth = width + 10
  ctx.stroke()
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.stroke()
}

function dot(ctx: MarkContext, color: string, x: number, y: number, radius: number): void {
  shape(ctx, color, () => ctx.arc(x, y, radius, 0, Math.PI * 2))
}

function drop(ctx: MarkContext, color: string, scale: number): void {
  const at = (value: number) => value * scale
  shape(ctx, color, () => {
    ctx.moveTo(0, at(-38))
    ctx.bezierCurveTo(at(10), at(-18), at(24), at(-2), at(24), at(14))
    ctx.bezierCurveTo(at(24), at(30), at(13), at(38), 0, at(38))
    ctx.bezierCurveTo(at(-13), at(38), at(-24), at(30), at(-24), at(14))
    ctx.bezierCurveTo(at(-24), at(-2), at(-10), at(-18), 0, at(-38))
    ctx.closePath()
  })
  // The glint.
  ctx.beginPath()
  ctx.arc(at(-9), at(17), at(6), 0, Math.PI * 2)
  ctx.fillStyle = RIM
  ctx.fill()
}

function heart(ctx: MarkContext, color: string): void {
  shape(ctx, color, () => {
    ctx.moveTo(0, 34)
    ctx.bezierCurveTo(-48, 2, -42, -36, -19, -34)
    ctx.bezierCurveTo(-7, -33, 0, -24, 0, -16)
    ctx.bezierCurveTo(0, -24, 7, -33, 19, -34)
    ctx.bezierCurveTo(42, -36, 48, 2, 0, 34)
    ctx.closePath()
  })
}

/** A star with four points. */
function star(ctx: MarkContext, color: string, x: number, y: number, radius: number): void {
  shape(ctx, color, () => {
    ctx.moveTo(x, y - radius)
    ctx.quadraticCurveTo(x + radius * 0.18, y - radius * 0.18, x + radius, y)
    ctx.quadraticCurveTo(x + radius * 0.18, y + radius * 0.18, x, y + radius)
    ctx.quadraticCurveTo(x - radius * 0.18, y + radius * 0.18, x - radius, y)
    ctx.quadraticCurveTo(x - radius * 0.18, y - radius * 0.18, x, y - radius)
    ctx.closePath()
  })
}

function exclaim(ctx: MarkContext, x: number): void {
  shape(ctx, RED, () => {
    ctx.moveTo(x - 10, -38)
    ctx.lineTo(x + 10, -38)
    ctx.lineTo(x + 5, 10)
    ctx.lineTo(x - 5, 10)
    ctx.closePath()
  })
  dot(ctx, RED, x, 31, 8)
}

function zed(ctx: MarkContext, x: number, y: number, half: number): void {
  line(ctx, INDIGO, 5 + half * 0.2, () => {
    ctx.moveTo(x - half, y - half)
    ctx.lineTo(x + half, y - half)
    ctx.lineTo(x - half, y + half)
    ctx.lineTo(x + half, y + half)
  })
}

/** `ms` is the time of the mark, for what moves inside it. */
const DRAWINGS: Readonly<Record<SymbolName, (ctx: MarkContext, ms: number) => void>> = Object.freeze({
  vein: (ctx, ms) => {
    // Four bent strokes that beat.
    const beat = 1 + 0.1 * Math.abs(Math.sin(ms / 150))
    ctx.scale(beat, beat)
    for (const [x, y] of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
      line(ctx, RED, 10, () => {
        ctx.moveTo(x * 9, y * 34)
        ctx.quadraticCurveTo(x * 9, y * 9, x * 34, y * 9)
      })
    }
  },
  sweat: (ctx, ms) => {
    ctx.translate(0, Math.min(8, ms / 150))
    drop(ctx, BLUE, 0.9)
  },
  sweatBig: (ctx, ms) => {
    ctx.translate(0, Math.min(6, ms / 200))
    drop(ctx, BLUE, 1)
  },
  question: (ctx, ms) => {
    ctx.rotate(0.14 * Math.sin(ms / 200))
    line(ctx, ORANGE, 13, () => {
      ctx.moveTo(-17, -20)
      ctx.bezierCurveTo(-17, -42, 19, -44, 19, -20)
      ctx.bezierCurveTo(19, -5, 0, -6, 0, 11)
    })
    dot(ctx, ORANGE, 0, 32, 7)
  },
  exclaim: ctx => exclaim(ctx, 0),
  exclaimDouble: (ctx) => {
    exclaim(ctx, -18)
    exclaim(ctx, 18)
  },
  heart: (ctx, ms) => {
    const beat = 1 + 0.08 * Math.abs(Math.sin(ms / 180))
    ctx.scale(beat, beat)
    heart(ctx, PINK)
  },
  flower: (ctx, ms) => {
    ctx.rotate(ms / 900)
    for (let petal = 0; petal < 5; petal += 1) {
      const angle = petal * Math.PI * 2 / 5 - Math.PI / 2
      dot(ctx, '#ff8cc6', 22 * Math.cos(angle), 22 * Math.sin(angle), 15)
    }
    dot(ctx, YELLOW, 0, 0, 12)
  },
  sparkle: (ctx, ms) => {
    star(ctx, YELLOW, -10, 6, 30 + 4 * Math.sin(ms / 130))
    star(ctx, YELLOW, 24, -24, 15 - 3 * Math.sin(ms / 130))
  },
  swirl: (ctx, ms) => {
    ctx.rotate(ms / 180)
    line(ctx, PURPLE, 8, () => {
      ctx.moveTo(0, 0)
      for (let step = 1; step <= 48; step += 1) {
        const angle = step * Math.PI / 12
        ctx.lineTo(step * 0.8 * Math.cos(angle), step * 0.8 * Math.sin(angle))
      }
    })
  },
  zzz: (ctx, ms) => {
    ctx.translate(0, -6 * Math.abs(Math.sin(ms / 420)))
    zed(ctx, -26, 24, 10)
    zed(ctx, 0, 2, 13)
    zed(ctx, 24, -23, 16)
  },
  gloom: (ctx) => {
    for (const [x, bottom] of [[-34, 6], [-17, 24], [0, 34], [17, 24], [34, 6]] as const) {
      line(ctx, INDIGO, 7, () => {
        ctx.moveTo(x, -34)
        ctx.lineTo(x, bottom)
      })
    }
  },
  tear: (ctx, ms) => {
    ctx.translate(0, Math.min(10, ms / 140))
    drop(ctx, BLUE, 1)
  },
  blush: (ctx) => {
    for (const x of [-24, 0, 24]) {
      line(ctx, PINK, 9, () => {
        ctx.moveTo(x + 10, -16)
        ctx.lineTo(x - 10, 16)
      })
    }
  },
  ellipsis: (ctx, ms) => {
    const count = Math.min(3, 1 + Math.floor(ms / 280))
    for (let index = 0; index < count; index += 1)
      dot(ctx, GRAY, -28 + index * 28, 0, 9)
  },
  note: (ctx, ms) => {
    ctx.rotate(0.16 * Math.sin(ms / 190))
    line(ctx, GREEN, 8, () => {
      ctx.moveTo(-14, 22)
      ctx.lineTo(-14, -26)
      ctx.lineTo(28, -34)
      ctx.lineTo(28, 14)
    })
    for (const [x, y] of [[-24, 24], [18, 16]] as const)
      shape(ctx, GREEN, () => ctx.ellipse(x, y, 12, 9, -0.35, 0, Math.PI * 2))
  },
  bulb: (ctx) => {
    shape(ctx, YELLOW, () => ctx.arc(0, -4, 21, 0, Math.PI * 2))
    shape(ctx, GRAY, () => {
      ctx.moveTo(-10, 20)
      ctx.lineTo(10, 20)
      ctx.lineTo(8, 34)
      ctx.lineTo(-8, 34)
      ctx.closePath()
    })
    for (const angle of [-Math.PI, -Math.PI * 0.75, -Math.PI / 2, -Math.PI / 4, 0]) {
      line(ctx, ORANGE, 6, () => {
        ctx.moveTo(33 * Math.cos(angle), -4 + 33 * Math.sin(angle))
        ctx.lineTo(41 * Math.cos(angle), -4 + 41 * Math.sin(angle))
      })
    }
  },
  sigh: (ctx, ms) => {
    // A small cloud that drifts from her mouth.
    ctx.translate(-Math.min(10, ms / 90), 0)
    shape(ctx, CLOUD, () => {
      ctx.moveTo(-18, 18)
      ctx.bezierCurveTo(-42, 20, -42, -10, -20, -8)
      ctx.bezierCurveTo(-18, -30, 14, -30, 16, -10)
      ctx.bezierCurveTo(40, -16, 42, 18, 18, 16)
      ctx.bezierCurveTo(10, 28, -10, 28, -18, 18)
      ctx.closePath()
    })
  },
  crack: (ctx) => {
    for (const points of [
      [[6, 10], [-8, -6], [-4, -16], [-24, -38]],
      [[12, 4], [14, -14], [26, -18], [24, -40]],
      [[0, 18], [-18, 14], [-24, 24], [-40, 16]],
    ] as const) {
      line(ctx, '#d9480f', 8, () => {
        ctx.moveTo(points[0][0], points[0][1])
        for (const [x, y] of points.slice(1))
          ctx.lineTo(x, y)
      })
    }
  },
  focus: (ctx) => {
    for (const [x1, y1, x2, y2] of [[-18, 22, -36, -8], [0, 16, 0, -28], [18, 22, 36, -8]] as const) {
      line(ctx, ORANGE, 9, () => {
        ctx.moveTo(x1, y1)
        ctx.lineTo(x2, y2)
      })
    }
  },
  scribble: (ctx, ms) => {
    ctx.rotate(0.2 * Math.sin(ms / 160))
    line(ctx, GRAY, 7, () => {
      ctx.moveTo(-34, 8)
      ctx.bezierCurveTo(-30, -34, 26, -36, 20, -4)
      ctx.bezierCurveTo(16, 22, -26, 20, -16, -6)
      ctx.bezierCurveTo(-6, -30, 40, -14, 30, 16)
      ctx.bezierCurveTo(22, 38, -10, 30, 4, 8)
    })
  },
  stars: (ctx, ms) => {
    // Three stars that circle over her head.
    for (let index = 0; index < 3; index += 1) {
      const angle = ms / 170 + index * Math.PI * 2 / 3
      const x = 30 * Math.cos(angle)
      const y = 13 * Math.sin(angle)
      shape(ctx, YELLOW, () => {
        for (let point = 0; point < 10; point += 1) {
          const radius = point % 2 === 0 ? 14 : 6
          const turn = point * Math.PI / 5 - Math.PI / 2
          if (point === 0)
            ctx.moveTo(x + radius * Math.cos(turn), y + radius * Math.sin(turn))
          else
            ctx.lineTo(x + radius * Math.cos(turn), y + radius * Math.sin(turn))
        }
        ctx.closePath()
      })
    }
  },
  speedLines: (ctx, ms) => {
    // Lines that stream up past her while she falls.
    const rise = (ms / 12) % 14
    for (const [x, top, length] of [[-24, -20, 34], [0, -30, 46], [24, -16, 30]] as const) {
      line(ctx, BLUE, 6, () => {
        ctx.moveTo(x, top - rise)
        ctx.lineTo(x, top + length - rise)
      })
    }
  },
  dust: (ctx, ms) => {
    // Small puffs that burst out fast and settle.
    const spread = 16 * (1 - Math.max(0, 1 - ms / 260) ** 3)
    for (const [x, y, radius] of [[-12 - spread, 6, 12], [6, -2 - spread / 3, 15], [20 + spread, 10, 9]] as const)
      shape(ctx, CLOUD, () => ctx.arc(x, y, radius, 0, Math.PI * 2))
  },
})

export function drawSymbol(ctx: MarkContext, name: SymbolName, size: number, ms: number): void {
  ctx.save()
  ctx.scale(size / 100, size / 100)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  DRAWINGS[name](ctx, ms)
  ctx.restore()
}

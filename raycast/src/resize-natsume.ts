import { LocalStorage, Toast, showHUD, showToast } from '@raycast/api'

import { controlTransport } from './env'
import { DEFAULT_SCALE, nextScale, sendControl, sizeCommand } from './lib/control'
import { ControlError } from './lib/errors'
import { CONTROL_ERROR_TEXTS, SCALE_TEXTS } from './lib/texts'
import { noteUse } from './lib/used'

const SCALE_KEY = 'natsume.scale'

/**
 * Makes Natsume one step bigger or smaller. The control socket has no query for the current
 * size, so the extension remembers the last scale that it sent. It is the right start after
 * the extension starts (the scale is 1 then). `home` does not change the size.
 */
export async function resizeNatsume(direction: 'bigger' | 'smaller'): Promise<void> {
  const stored = Number(await LocalStorage.getItem<string>(SCALE_KEY))
  const current = Number.isFinite(stored) && stored > 0 ? stored : DEFAULT_SCALE
  const next = nextScale(current, direction)
  if (next === undefined) {
    await showHUD(direction === 'bigger' ? SCALE_TEXTS.atMax : SCALE_TEXTS.atMin)
    return
  }
  try {
    await sendControl(sizeCommand(next), controlTransport())
  }
  catch (error) {
    const code = error instanceof ControlError ? error.code : 'no-reply'
    await showToast({ style: Toast.Style.Failure, title: CONTROL_ERROR_TEXTS[code].title, message: CONTROL_ERROR_TEXTS[code].detail })
    return
  }
  await LocalStorage.setItem(SCALE_KEY, String(next))
  const percent = Math.round(next * 100)
  await showHUD(direction === 'bigger' ? SCALE_TEXTS.bigger(percent) : SCALE_TEXTS.smaller(percent))
  await noteUse(direction, controlTransport())
}

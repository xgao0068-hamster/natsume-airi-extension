import { LocalStorage, Toast, showHUD, showToast } from '@raycast/api'

import { controlTransport } from './env'
import { currentSize, nextScale, sendControl, sizeCommand } from './lib/control'
import { ControlError } from './lib/errors'
import { CONTROL_ERROR_TEXTS, SCALE_TEXTS } from './lib/texts'
import { noteUse } from './lib/used'

const SCALE_KEY = 'natsume.scale'

/**
 * Makes Natsume one step bigger or smaller than she is now. The extension is asked for her size. One that
 * does not know the question leaves the last scale that was sent from here.
 */
export async function resizeNatsume(direction: 'bigger' | 'smaller'): Promise<void> {
  const { scale, max } = await currentSize(controlTransport(), await LocalStorage.getItem<string>(SCALE_KEY))
  const next = nextScale(scale, direction, max)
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

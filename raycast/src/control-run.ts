import type { ControlCommand, ControlTransport } from './lib/control'

import { Toast, showHUD, showToast } from '@raycast/api'

import { controlTransport } from './env'
import { sendControl, silentReason } from './lib/control'
import { ControlError } from './lib/errors'
import { CONTROL_ERROR_TEXTS, CONTROL_SILENT_TEXTS } from './lib/texts'

/** Sends one command to Natsume. It says the result in a HUD, or in a toast that says what went wrong. */
export async function runControlCommand(command: ControlCommand, okText: string, transport: ControlTransport = controlTransport()): Promise<boolean> {
  try {
    await sendControl(command, transport)
  }
  catch (error) {
    const silent = silentReason(error)
    if (silent) {
      await showHUD(CONTROL_SILENT_TEXTS[silent])
      return false
    }
    const code = error instanceof ControlError ? error.code : 'no-reply'
    const message = CONTROL_ERROR_TEXTS[code]
    await showToast({ style: Toast.Style.Failure, title: message.title, message: message.detail })
    return false
  }
  await showHUD(okText)
  return true
}

import type { LaunchPorts } from './lib/airi-launch'
import type { ControlCommand, ControlTransport } from './lib/control'

import { Toast, showHUD, showToast } from '@raycast/api'

import { controlTransport } from './env'
import { sendCalling } from './lib/airi-launch'
import { raycastCommandOf, sendControl, showBlocked, silentReason } from './lib/control'
import { ControlError } from './lib/errors'
import { CONTROL_BLOCKED_TEXTS, CONTROL_ERROR_TEXTS, CONTROL_SILENT_TEXTS } from './lib/texts'
import { noteUse } from './lib/used'

/**
 * Sends one command to Natsume. It says the result in a HUD, or in a toast that says what went wrong. With `launch`,
 * for the commands that call her, AIRI is opened first when it does not run.
 */
export async function runControlCommand(command: ControlCommand, okText: string, transport: ControlTransport = controlTransport(), launch?: LaunchPorts): Promise<boolean> {
  let reply: string
  try {
    reply = await (launch ? sendCalling(command, transport, launch) : sendControl(command, transport))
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
  const blocked = command.type === 'show' ? showBlocked(reply) : undefined
  await showHUD(blocked ? CONTROL_BLOCKED_TEXTS[blocked] : okText)
  const name = raycastCommandOf(command)
  if (name)
    await noteUse(name, controlTransport())
  return true
}

import type { ControlTransport, RaycastCommand } from './control'

import { encodeLine, usedCommand } from './control'

/**
 * Tells her that a command ran, for her count of use: only its name. It goes to the control socket alone, so it
 * never wakes her or opens AIRI, and any failure is let be.
 */
export async function noteUse(command: RaycastCommand, transport: ControlTransport): Promise<void> {
  try {
    await transport(encodeLine(usedCommand(command)))
  }
  catch {
    // She does not run, or is an older one that does not count.
  }
}

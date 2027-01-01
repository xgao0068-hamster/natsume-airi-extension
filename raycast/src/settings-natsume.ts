import { runControlCommand } from './control-run'
import { controlLaunch, controlTransport } from './env'
import { openSettingsCommand } from './lib/control'
import { CONTROL_OK_TEXTS } from './lib/texts'

export default async function Command() {
  await runControlCommand(openSettingsCommand(), CONTROL_OK_TEXTS.settings, controlTransport(), controlLaunch())
}

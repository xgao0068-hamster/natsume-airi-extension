import { runControlCommand } from './control-run'
import { quietCommand } from './lib/control'
import { CONTROL_OK_TEXTS } from './lib/texts'

export default async function Command() {
  await runControlCommand(quietCommand(false), CONTROL_OK_TEXTS.quietOff)
}

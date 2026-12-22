import { runControlCommand } from './control-run'
import { hideCommand } from './lib/control'
import { CONTROL_OK_TEXTS } from './lib/texts'

export default async function Command() {
  await runControlCommand(hideCommand(), CONTROL_OK_TEXTS.hide)
}

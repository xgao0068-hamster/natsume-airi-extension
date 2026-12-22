import { runControlCommand } from './control-run'
import { showCommand } from './lib/control'
import { CONTROL_OK_TEXTS } from './lib/texts'

export default async function Command() {
  await runControlCommand(showCommand(), CONTROL_OK_TEXTS.show)
}

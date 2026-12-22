import { runControlCommand } from './control-run'
import { homeCommand } from './lib/control'
import { CONTROL_OK_TEXTS } from './lib/texts'

export default async function Command() {
  await runControlCommand(homeCommand(), CONTROL_OK_TEXTS.home)
}

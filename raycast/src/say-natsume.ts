import type { LaunchProps } from '@raycast/api'

import { Toast, showToast } from '@raycast/api'

import { runControlCommand } from './control-run'
import { sayCommand } from './lib/control'
import { ControlError } from './lib/errors'
import { CONTROL_ERROR_TEXTS, CONTROL_OK_TEXTS } from './lib/texts'

/** The bubble only shows the text. The text does not go to a model. */
export default async function Command(props: LaunchProps<{ arguments: { text: string } }>) {
  try {
    await runControlCommand(sayCommand(props.arguments.text), CONTROL_OK_TEXTS.say)
  }
  catch (error) {
    const code = error instanceof ControlError ? error.code : 'bad-input'
    await showToast({ style: Toast.Style.Failure, title: CONTROL_ERROR_TEXTS[code].title, message: CONTROL_ERROR_TEXTS[code].detail })
  }
}

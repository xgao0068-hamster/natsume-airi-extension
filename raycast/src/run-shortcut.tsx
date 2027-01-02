import { Action, ActionPanel, List, Toast, showToast } from '@raycast/api'
import { usePromise } from '@raycast/utils'

import { controlTransport } from './env'
import { nodeExec } from './lib/exec-node'
import { ShortcutsError, listShortcuts, runShortcut } from './lib/shortcuts'
import { SHORTCUT_ERROR_TEXTS, SHORTCUT_TEXTS } from './lib/texts'
import { noteUse } from './lib/used'

async function run(name: string): Promise<void> {
  const toast = await showToast({ style: Toast.Style.Animated, title: SHORTCUT_TEXTS.running(name) })
  try {
    await runShortcut(nodeExec, name)
    toast.style = Toast.Style.Success
    toast.title = SHORTCUT_TEXTS.done(name)
    await noteUse('shortcut', controlTransport())
  }
  catch (error) {
    const message = SHORTCUT_ERROR_TEXTS[error instanceof ShortcutsError ? error.code : 'run-failed']
    toast.style = Toast.Style.Failure
    toast.title = message.title
    toast.message = message.detail
  }
}

export default function Command() {
  const { data, isLoading, error } = usePromise(() => listShortcuts(nodeExec))
  const failure = error ? SHORTCUT_ERROR_TEXTS['list-failed'] : undefined

  return (
    <List isLoading={isLoading} searchBarPlaceholder={SHORTCUT_TEXTS.searchPlaceholder}>
      {failure
        ? <List.EmptyView title={failure.title} description={failure.detail} />
        : <List.EmptyView title={SHORTCUT_TEXTS.empty} />}
      {(data ?? []).map(name => (
        <List.Item
          key={name}
          title={name}
          actions={(
            <ActionPanel>
              <Action title={SHORTCUT_TEXTS.runAction} onAction={() => run(name)} />
            </ActionPanel>
          )}
        />
      ))}
    </List>
  )
}

import type { Board, BoardItem } from './lib/bots'

import { Action, ActionPanel, Detail, Icon, List, Toast, showToast } from '@raycast/api'
import { usePromise } from '@raycast/utils'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { controlTransport } from './env'
import { itemText, leavingText } from './lib/board-text'
import { itemKey, KEPT_FILE, keptTargets, readBoard, readNote } from './lib/bots'
import { SOCKET_FOLDER } from './lib/control'
import { nodeExec } from './lib/exec-node'
import { BOARD_ERROR_TEXTS, BOARD_TEXTS } from './lib/texts'
import { noteUse } from './lib/used'
import { targetKey } from '../../extension/shared/orca'

const ports = { launch: nodeExec, home: homedir() }

async function load(withDone: boolean): Promise<Board> {
  const kept = await readFile(join(homedir(), 'Library', 'Application Support', SOCKET_FOLDER, KEPT_FILE), 'utf8').catch(() => undefined)
  return readBoard(ports, keptTargets(kept), { now: Date.now(), withDone })
}

async function openOrca(): Promise<void> {
  const result = await nodeExec('/usr/bin/open', ['-a', 'Orca'], { timeoutMs: 10_000, maxBytes: 4000 })
  if (result.code !== 0)
    await showToast({ style: Toast.Style.Failure, title: BOARD_TEXTS.openFailed })
}

const OpenOrca = () => <Action title={BOARD_TEXTS.openOrca} icon={Icon.AppWindow} onAction={openOrca} />

function ItemView({ item }: { item: BoardItem }) {
  const { data, isLoading } = usePromise((target: BoardItem) => readNote(ports, target), [item])
  return (
    <Detail
      isLoading={isLoading}
      markdown={itemText(item, data)}
      actions={(
        <ActionPanel>
          <OpenOrca />
        </ActionPanel>
      )}
    />
  )
}

export function ProgressView() {
  // Once for each time it is opened, not for each read.
  usePromise(() => noteUse('progress', controlTransport()))
  const { data, isLoading, revalidate } = usePromise(() => load(true))
  const actions = (item?: BoardItem) => (
    <ActionPanel>
      {item ? <Action.Push title={BOARD_TEXTS.detail} icon={Icon.Document} target={<ItemView item={item} />} /> : null}
      <OpenOrca />
      <Action title={BOARD_TEXTS.reload} icon={Icon.ArrowClockwise} onAction={revalidate} />
    </ActionPanel>
  )
  const rows = (items: BoardItem[]) => items.map(item => (
    <List.Item
      key={itemKey(item)}
      title={item.title}
      accessories={(data?.targets.length ?? 0) > 1 ? [{ text: targetKey(item.bot) }] : []}
      actions={actions(item)}
    />
  ))
  const complete = data !== undefined && data.failures.length === 0 && !data.cut
  const needsTitle = data === undefined ? undefined : complete ? BOARD_TEXTS.needs(data.needs.length) : BOARD_TEXTS.needsUnknown(data.needs.length)
  return (
    <List isLoading={isLoading} navigationTitle={needsTitle} searchBarPlaceholder={BOARD_TEXTS.searchPlaceholder}>
      {data && data.targets.length === 0
        ? <List.EmptyView title={BOARD_TEXTS.noTargets} description={BOARD_TEXTS.noTargetsHint} actions={actions()} />
        : null}
      {data && data.targets.length > 0
        ? (
            <>
              {/* The count is the first thing that is seen, also when it is 0. */}
              <List.Section title={needsTitle}>
                {data.needs.length > 0 ? rows(data.needs) : <List.Item title={complete ? BOARD_TEXTS.noNeeds : BOARD_TEXTS.notSure} actions={actions()} />}
              </List.Section>
              <List.Section title={BOARD_TEXTS.failed}>
                {data.failures.map(failure => (
                  <List.Item key={targetKey(failure.bot)} icon={Icon.Warning} title={targetKey(failure.bot)} subtitle={BOARD_ERROR_TEXTS[failure.why]} actions={actions()} />
                ))}
              </List.Section>
              <List.Section title={BOARD_TEXTS.inProgress}>{rows(data.inProgress)}</List.Section>
              <List.Section title={BOARD_TEXTS.waiting}>{rows(data.waiting)}</List.Section>
              <List.Section title={BOARD_TEXTS.doneToday} subtitle={data.cut ? BOARD_TEXTS.cut : undefined}>{rows(data.doneToday)}</List.Section>
            </>
          )
        : null}
    </List>
  )
}

export function LeavingView() {
  usePromise(() => noteUse('leaving', controlTransport()))
  const { data, isLoading, revalidate } = usePromise(() => load(false))
  return (
    <Detail
      isLoading={isLoading}
      markdown={data ? leavingText(data) : BOARD_TEXTS.loading}
      actions={(
        <ActionPanel>
          <OpenOrca />
          <Action title={BOARD_TEXTS.reload} icon={Icon.ArrowClockwise} onAction={revalidate} />
          {data ? <Action.CopyToClipboard content={leavingText(data)} /> : null}
        </ActionPanel>
      )}
    />
  )
}

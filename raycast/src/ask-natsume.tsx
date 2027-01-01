import type { AskViewState } from './lib/ask-session'
import type { AskErrorCode } from './lib/errors'

import { Action, ActionPanel, Detail, List, Toast, openExtensionPreferences, showToast, useNavigation } from '@raycast/api'
import { useRef, useState, useSyncExternalStore } from 'react'

import { askDeps, controlLaunch, controlTransport, openOfficialApp } from './env'
import { launchAiri } from './lib/airi-launch'
import { exceedsQuestionLimit } from './lib/ask'
import { AskSession } from './lib/ask-session'
import { openChatCommand, sendControl } from './lib/control'
import { AFTER_SEND_NOTE, ASK_ERROR_TEXTS, ASK_TEXTS, PHASE_TEXTS, QUEUED_TEXT } from './lib/texts'

/** The errors for which the official app is the thing to open. */
const OPEN_AIRI_CODES: readonly AskErrorCode[] = ['not-running', 'auth-timeout', 'not-ready', 'no-model', 'no-session', 'airi-failed', 'empty-answer']
const PREFERENCE_CODES: readonly AskErrorCode[] = ['no-token', 'bad-token']
/** The errors after which the user may want to ask again by hand. */
const ASK_AGAIN_CODES: readonly AskErrorCode[] = ['no-answer', 'connection-lost', 'server-error', 'frame-too-large', 'aborted', 'busy']

function quote(text: string): string {
  return text.split('\n').map(line => `> ${line}`).join('\n')
}

function renderMarkdown(state: AskViewState): string {
  const head = `## ${ASK_TEXTS.youHeading}\n\n${quote(state.question)}\n\n`
  if (state.status === 'unconfirmed')
    return `${head}## ${ASK_TEXTS.natsumeHeading}\n\n${ASK_TEXTS.unconfirmed}\n\n${state.text}`
  if (state.status === 'done')
    return `${head}## ${ASK_TEXTS.natsumeHeading}\n\n${state.text}`
  if (state.status === 'running') {
    const wait = state.phase === 'queued' ? QUEUED_TEXT : PHASE_TEXTS[state.phase]
    return state.text === ''
      ? `${head}${wait}`
      : `${head}## ${ASK_TEXTS.natsumeHeading}\n\n${state.text}\n\n---\n\n${wait}`
  }
  const message = ASK_ERROR_TEXTS[state.code]
  const note = state.afterSend ? `\n\n${AFTER_SEND_NOTE}` : ''
  return `${head}### ${message.title}\n\n${message.detail}${note}`
}

/**
 * Opens the official app, and asks Natsume to bring the chat window to the front. It says so when the app did not
 * open.
 */
async function openAiri(): Promise<void> {
  const ports = controlLaunch()
  try {
    // An app that runs is brought to the front. One that does not is waited for, so that the chat can be asked.
    if (await launchAiri(ports) === undefined)
      await openOfficialApp()
  }
  catch {
    await showToast({ style: Toast.Style.Failure, title: ASK_TEXTS.openAiriFailed, message: ASK_TEXTS.openAiriFailedDetail })
    return
  }
  // Without the extension, or with an older one, the app is open all the same.
  await sendControl(openChatCommand(), controlTransport()).catch(() => undefined)
}

// Navigation owns the current attempt, even before React renders a manual retry.
class AnswerPage {
  leaving = false
  edit = false

  constructor(public current: AskSession) {}

  cancel() {
    if (this.current.getState().status === 'running')
      this.current.cancel()
  }
}

function AnswerScreen({ page }: { page: AnswerPage }) {
  const { pop } = useNavigation()
  // A new session is made only by an action of the user ("ask again by hand").
  const [session, setSession] = useState(page.current)
  const snapshot = useSyncExternalStore(session.subscribe, session.getState)
  const state: AskViewState = snapshot.status === 'failed' && snapshot.partial !== ''
    ? { status: 'unconfirmed', question: snapshot.question, text: snapshot.partial }
    : snapshot

  const askAgainByHand = () => {
    if (page.leaving || page.current !== session)
      return
    page.current = new AskSession(state.question, askDeps())
    setSession(page.current)
  }

  const leave = (edit = false) => {
    if (page.leaving || page.current !== session)
      return
    page.leaving = true
    page.edit = edit
    page.cancel()
    pop()
  }

  return (
    <Detail
      isLoading={state.status === 'running'}
      navigationTitle={ASK_TEXTS.screenTitle}
      markdown={renderMarkdown(state)}
      actions={(
        <ActionPanel>
          {state.status === 'done' && (
            <Action.CopyToClipboard title={ASK_TEXTS.copy} content={state.text} />
          )}
          {state.status === 'unconfirmed' && (
            <Action.CopyToClipboard title={ASK_TEXTS.copyReceived} content={state.text} />
          )}
          {state.status === 'unconfirmed' && (
            <Action title={ASK_TEXTS.openAiri} onAction={openAiri} />
          )}
          {state.status === 'running' && (
            <Action title={ASK_TEXTS.cancel} onAction={() => leave()} />
          )}
          {state.status === 'failed' && OPEN_AIRI_CODES.includes(state.code) && (
            <Action title={ASK_TEXTS.openAiri} onAction={openAiri} />
          )}
          {state.status === 'failed' && PREFERENCE_CODES.includes(state.code) && (
            <Action title={ASK_TEXTS.openPreferences} onAction={openExtensionPreferences} />
          )}
          {state.status === 'failed' && (OPEN_AIRI_CODES.includes(state.code) || ASK_AGAIN_CODES.includes(state.code)) && (
            <Action title={ASK_TEXTS.resend} onAction={askAgainByHand} />
          )}
          <Action title={ASK_TEXTS.askAgain} onAction={() => leave()} />
          {state.status === 'failed' && !state.afterSend && (
            <Action title={ASK_TEXTS.edit} onAction={() => leave(true)} />
          )}
        </ActionPanel>
      )}
    />
  )
}

/**
 * The screen where the user types. In a form the main key would be Command and Return, so the
 * input is the search bar of a list, and the one item of the list sends on Return.
 */
export default function Command() {
  const { push } = useNavigation()
  const [draft, setDraft] = useState({ text: '', tooLong: false })
  const { text } = draft
  // A second Return before the screen opens must not send a second question.
  const active = useRef<AnswerPage | undefined>(undefined)
  // Restoring identical text for editing must also invalidate the old Return action.
  const input = useRef(draft)
  function changeText(value: string, tooLong = exceedsQuestionLimit(value)) {
    input.current = { text: value, tooLong }
    setDraft(input.current)
  }

  function submit() {
    const question = text
    if (draft !== input.current || question.trim() === '' || draft.tooLong || active.current)
      return
    // The question is sent here, once, when the user presses Return. The screen below only shows the state.
    const deps = askDeps()
    if (exceedsQuestionLimit(question, deps.channel.limits)) {
      changeText(question, true)
      return
    }
    const page = new AnswerPage(new AskSession(question, deps))
    active.current = page
    push(<AnswerScreen page={page} />, () => {
      if (active.current !== page)
        return
      page.leaving = true
      page.cancel()
      active.current = undefined
      changeText(page.edit ? question : '')
    })
  }

  const hint = draft.tooLong
    ? ASK_ERROR_TEXTS['too-long']
    : text.trim() === '' ? { title: ASK_TEXTS.hintTitle, detail: ASK_TEXTS.hintDetail } : undefined

  return (
    <List
      filtering={false}
      searchText={text}
      onSearchTextChange={value => changeText(value)}
      navigationTitle={ASK_TEXTS.screenTitle}
      searchBarPlaceholder={ASK_TEXTS.hintTitle}
    >
      {hint
        ? <List.EmptyView title={hint.title} description={hint.detail} />
        : (
            <List.Item
              title={text}
              subtitle={ASK_TEXTS.itemSubtitle}
              actions={(
                <ActionPanel>
                  <Action title={ASK_TEXTS.submit} onAction={submit} />
                </ActionPanel>
              )}
            />
          )}
    </List>
  )
}

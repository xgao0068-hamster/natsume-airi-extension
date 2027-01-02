import type { AskSession } from './ask-session'
import type { RunAskDeps } from './session'

import { expect, it, vi } from 'vitest'

import { ASK_LIMITS, NO_CONSUMER_MESSAGE } from '../../../extension/main/ask-queue'
import { LIMITS } from '../../../extension/shared'
import { askLine } from './ask-client'
import { fakeExtension, ManualClock } from './test-support'
import { AFTER_SEND_NOTE, ASK_ERROR_TEXTS, ASK_TEXTS, QUEUED_TEXT } from './texts'

// Exercise the command and its actual navigation callbacks without a Raycast runtime.
const ui = vi.hoisted(() => {
  const element = (type: unknown, props: unknown) => ({ type, props })
  return {
    element,
    push: vi.fn(),
    open: vi.fn(async () => {}),
      control: vi.fn(async () => 'ok'),
    pop: () => ui.push.mock.lastCall![1](),
    draft: { text: '', tooLong: false },
    refs: [] as { current: unknown }[],
    index: 0,
    session: undefined as AskSession | undefined,
    deps: vi.fn<() => RunAskDeps>(),
  }
})
// AIRI does not run, so "open AIRI" opens it one time, and it is ready at once.
vi.mock('../env', () => ({
  askDeps: ui.deps,
  controlTransport: () => ui.control,
  openOfficialApp: ui.open,
  controlLaunch: () => ({ clock: { now: () => 0 }, open: ui.open, running: async () => false, ready: async () => true }),
}))
vi.mock('@raycast/api', () => ({
  Action: { CopyToClipboard: 'Copy' }, ActionPanel: 'Panel', Detail: 'Detail', List: { Item: 'Item' },
  useNavigation: () => ui,
}))
vi.mock('react/jsx-runtime', () => ({ jsx: ui.element, jsxs: ui.element }))
vi.mock('react/jsx-dev-runtime', () => ({ jsxDEV: ui.element }))
vi.mock('react', () => ({
  useRef: (current: unknown) => ui.refs[ui.index++] ??= { current },
  useState: (initial: string | typeof ui.draft | AskSession) => {
    // Also exercise the original command, which used a plain string for its input.
    if (typeof initial === 'string')
      return [ui.draft.text, (text: string) => { ui.draft = { text, tooLong: false } }]
    return 'text' in initial
      ? [ui.draft, (value: typeof ui.draft) => { ui.draft = value }]
      : [ui.session ?? initial, (value: AskSession) => { ui.session = value }]
  },
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}))

async function setup(limits?: Parameters<typeof fakeExtension>[1]) {
  // The root test project has no JSX or Raycast types.
  const path = '../ask-natsume.tsx'
  const { default: renderCommand } = await import(path)
  ui.refs = []
  ui.draft = { text: '', tooLong: false }
  function Command() {
    ui.index = 0
    return renderCommand()
  }
  vi.clearAllMocks()
  const clock = new ManualClock()
  const extension = fakeExtension(clock, limits)
  await clock.advanceAsync(10)
  ui.deps.mockReturnValue({ clock, connect: extension.connect })
  function submit(text: string) {
    ui.session = undefined
    Command().props.onSearchTextChange(text)
    const send = Command().props.children.props.actions?.props.children.props.onAction
    send?.()
    return send
  }
  function render() {
    const [screen] = ui.push.mock.lastCall!
    return screen.type(screen.props).props
  }
  function titles(): string[] {
    return render().actions.props.children.filter(Boolean).map((item: { props: { title: string } }) => item.props.title)
  }
  function action(title: string) {
    return render().actions.props.children.find((item: { props?: { title: string } }) => item.props?.title === title)?.props
  }
  function act(title: string) {
    action(title).onAction()
  }
  return { clock, extension, submit, render, act, action, titles, Command }
}

it.each(['back', 'ask again', 'cancel', 'retry then back'])('drops a queued question on %s (PRO-1512)', async (route) => {
  const { clock, extension, submit, render, act } = await setup()
  if (route === 'retry then back') {
    extension.down = true
    submit('old')
    await clock.advanceAsync(100)
    extension.down = false
  }
  const release = extension.hold('held')
  await clock.advanceAsync(100)
  if (route === 'retry then back')
    act(ASK_TEXTS.resend)
  else
    submit('old')
  await clock.advanceAsync(100)
  expect(render().markdown).toContain(QUEUED_TEXT)
  if (route === 'cancel')
    act(ASK_TEXTS.cancel)
  else if (route === 'ask again')
    act(ASK_TEXTS.askAgain)
  else
    ui.pop()
  expect(ui.draft.text).toBe('')
  release()
  await clock.advanceAsync(500)
  submit('next')
  await clock.advanceAsync(500)
  expect(extension.sent()).toEqual(['held', 'next'])
  ui.pop()
  await clock.advanceAsync(500)
  expect(extension.queue.waiting).toBe(false)
})

it('keeps waiting across redraws and never resends on return', async () => {
  const { clock, extension, submit, render, act } = await setup()
  submit('sent')
  await clock.advanceAsync(500)
  expect(render().isLoading).toBe(true)
  await clock.advanceAsync(500)
  expect(render().isLoading).toBe(true)
  expect(render().markdown).toContain('不能撤回')
  expect(extension.queue.waiting).toBe(true)
  act(ASK_TEXTS.askAgain)
  await clock.advanceAsync(500)
  expect(extension.queue.waiting).toBe(false)
  expect(extension.sent()).toEqual(['sent'])
})

const endings = ['disconnect', 'quiet', 'server error', 'late refusal']
it.each(endings.flatMap(end => [false, true].map(foreign => ({ end, foreign }))))(
  'offers only the received answer after $end (foreign completion: $foreign) (PRO-1538)', async ({ end, foreign }) => {
    const { clock, extension, submit, render, action, titles } = await setup()
    submit('问题')
    await clock.advanceAsync(100)
    const { socket, id: parentId } = extension.official.accepted[0]!
    extension.official.answer(socket, { text: '我先查一下', parentId })
    await clock.advanceAsync(6000)
    expect(render().isLoading).toBe(true)
    extension.official.answer(socket, { text: '```js\n结果🙂', parentId })
    await clock.advanceAsync(100)
    if (foreign)
      socket.push('output:gen-ai:chat:complete', { text: '问题' }, 'other')
    await clock.advanceAsync(100)
    expect(render().isLoading).toBe(true)
    if (end === 'disconnect')
      socket.drop()
    if (end === 'server error')
      socket.push('error', { message: 'failed' }, parentId)
    if (end === 'late refusal')
      socket.push('error', { message: NO_CONSUMER_MESSAGE }, parentId)
    await clock.advanceAsync(ASK_LIMITS.tailMs)
    const answer = '我先查一下\n\n```js\n结果🙂'
    expect(render().markdown).toContain('已收到这些内容，还不能确认夏目是否答完。')
    expect(render().markdown).toContain(`答完。\n\n${answer}`)
    expect(titles()).toEqual(['复制已收到的内容', ASK_TEXTS.openAiri, ASK_TEXTS.askAgain])
    expect(action('复制已收到的内容').content).toBe(answer)
    expect(action(ASK_TEXTS.openAiri)).toBeDefined()
    expect(action(ASK_TEXTS.resend)).toBeUndefined()
    expect(action('修改问题')).toBeUndefined()
    expect(extension.sent()).toHaveLength(1)
    expect(extension.queue.waiting).toBe(false)
  },
)

it('edits only an unsent question and submits the changed text exactly once (PRO-1538)', async () => {
  const { clock, extension, submit, render, action } = await setup()
  extension.down = true
  const original = '  原文🙂  '
  const oldSend = submit(original)
  const oldPop = ui.push.mock.lastCall![1]
  await clock.advanceAsync(100)
  expect(action('修改问题')).toBeDefined()
  const retry = action(ASK_TEXTS.resend).onAction
  const edit = action('修改问题').onAction
  edit()
  expect(ui.draft.text).toBe(original)
  extension.down = false
  retry()
  oldSend()
  await clock.advanceAsync(5000)
  expect(extension.sent()).toEqual([])
  const send = submit(' 改写🙂 ')
  send()
  oldPop()
  edit()
  await clock.advanceAsync(500)
  expect(extension.sent()).toEqual([' 改写🙂 '])
  const { socket, id } = extension.official.accepted[0]!
  socket.push('output:gen-ai:chat:complete', { message: { content: '答' } }, id)
  await clock.advanceAsync(100)
  expect(render().markdown).not.toContain('还不能确认')
  expect(action(ASK_TEXTS.copy)?.content).toBe('答')
  ui.pop()
  expect(ui.draft.text).toBe('')
  expect(extension.queue.waiting).toBe(false)
})

it('ignores stale edit and retry actions while leaving a new attempt', async () => {
  const { clock, extension, submit, action } = await setup()
  extension.down = true
  submit('旧问题')
  await clock.advanceAsync(100)
  expect(action('修改问题')).toBeDefined()
  const edit = action('修改问题').onAction
  const retry = action(ASK_TEXTS.resend).onAction
  extension.down = false
  retry()
  retry()
  edit()
  expect(ui.draft.text).toBe('旧问题')
  ui.pop()
  expect(ui.draft.text).toBe('')
  await clock.advanceAsync(500)
  expect(extension.sent()).toEqual([])
  expect(ui.deps).toHaveBeenCalledTimes(2)
})

it('keeps oversized input in place without starting an attempt', async () => {
  const { Command, submit, extension, clock } = await setup()
  const bytes = (text: string) => new TextEncoder().encode(text).byteLength
  // What is left of one line of the control socket for the question.
  const room = LIMITS.controlLineBytes - (bytes(askLine('', true)) - 1)
  const start = '文'.repeat(Math.floor((room - 4) / 3)) + '🙂'
  const valid = start + 'x'.repeat(room - bytes(start))
  submit(valid + ' ')
  expect(ui.deps).not.toHaveBeenCalled()
  expect(ui.push).not.toHaveBeenCalled()
  expect(Command().props.searchText).toBe(valid + ' ')
  expect(Command().props.children.props.title).toContain('问题太长')
  submit(valid)
  await clock.advanceAsync(500)
  expect(extension.sent()).toEqual([valid])
  ui.pop()
  await clock.advanceAsync(500)
})

it('respects a shorter limit before opening the answer page', async () => {
  const { submit, Command, extension } = await setup()
  ui.deps().limits = { maxLineBytes: 50 }
  submit('问🙂 ')
  expect(ui.push).not.toHaveBeenCalled()
  expect(Command().props.searchText).toBe('问🙂 ')
  expect(Command().props.children.props.title).toContain('问题太长')
  expect(extension.sent()).toEqual([])
})

it('keeps a sent question out of edit and retries only on request', async () => {
  const { submit, render, action, extension, clock } = await setup()
  submit('重问')
  await clock.advanceAsync(100)
  const first = extension.official.sockets[0]!
  const late = first.onmessage!
  first.drop()
  await clock.advanceAsync(100)
  expect(render().markdown).toContain('不会自动重发')
  expect(action('修改问题')).toBeUndefined()
  expect(extension.sent()).toHaveLength(1)
  const retry = action(ASK_TEXTS.resend).onAction
  retry()
  retry()
  await clock.advanceAsync(5000)
  late({ data: JSON.stringify({ type: 'output:gen-ai:chat:complete', data: { text: '重问', message: { content: '旧' } } }) })
  await clock.advanceAsync(100)
  expect(render().isLoading).toBe(true)
  expect(render().markdown).not.toContain('旧')
  expect(extension.sent()).toEqual(['重问', '重问'])
  expect(extension.queue.waiting).toBe(true)
  ui.pop()
  await clock.advanceAsync(100)
  expect(extension.queue.waiting).toBe(false)
  expect(ui.draft.text).toBe('')
})

it.each(['not-running', 'no-model', 'no-token', 'busy'] as const)('appends edit after the existing %s actions', async (code) => {
  const { extension, clock, submit, render, titles, action } = await setup(code === 'busy' ? { maxWaiting: 0 } : undefined)
  const release = code === 'busy' ? extension.hold('held') : undefined
  if (code === 'not-running')
    extension.down = true
  if (code === 'no-model')
    extension.setState(async () => 'no-model')
  if (code === 'no-token') {
    extension.setConfig(async () => {
      throw new Error('missing')
    })
    extension.official.sockets[0]!.drop()
  }
  submit('问')
  await clock.advanceAsync(5000)
  expect(render().markdown).toContain(ASK_ERROR_TEXTS[code].title)
  const original = code === 'busy' ? [ASK_TEXTS.resend, ASK_TEXTS.askAgain] : [ASK_TEXTS.openAiri, ASK_TEXTS.resend, ASK_TEXTS.askAgain]
  expect(titles()).toEqual([...original, '修改问题'])
  release?.()
  if (code !== 'busy') {
    await action(ASK_TEXTS.openAiri).onAction()
    expect(ui.open).toHaveBeenCalledOnce()
    expect(ui.control).toHaveBeenCalledOnce()
  }
  extension.down = false
  extension.setState(async () => 'unknown')
  extension.setConfig(async () => JSON.stringify({ authToken: extension.official.token }))
  expect(extension.sent()).not.toContain('问')
  action(ASK_TEXTS.resend).onAction()
  await clock.advanceAsync(5000)
  expect(extension.sent().filter(text => text === '问')).toEqual(['问'])
  action(ASK_TEXTS.askAgain).onAction()
  await clock.advanceAsync(100)
  expect(ui.draft.text).toBe('')
  expect(extension.queue.waiting).toBe(false)
})

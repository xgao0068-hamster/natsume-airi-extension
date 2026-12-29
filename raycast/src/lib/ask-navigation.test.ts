import type { AskSession } from './ask-session'
import type { RunAskDeps } from './session'

import { expect, it, vi } from 'vitest'

import { ASK_LIMITS, NO_CONSUMER_MESSAGE } from './ask'
import { acquireLock } from './lock'
import { FakeChannel, ManualClock, MemoryLockFs, counterIds } from './test-support'
import { ASK_TEXTS, QUEUED_TEXT } from './texts'

// Exercise the command and its actual navigation callbacks without a Raycast runtime.
const ui = vi.hoisted(() => {
  const element = (type: unknown, props: unknown) => ({ type, props })
  return {
    element,
    push: vi.fn(),
    pop: () => ui.push.mock.lastCall![1](),
    draft: { text: '', tooLong: false },
    refs: [] as { current: unknown }[],
    index: 0,
    session: undefined as AskSession | undefined,
    deps: vi.fn<() => RunAskDeps>(),
  }
})
vi.mock('../env', () => ({ askDeps: ui.deps }))
vi.mock('@raycast/api', () => ({
  Action: { CopyToClipboard: 'Copy' }, ActionPanel: 'Panel', Detail: 'Detail', List: { Item: 'Item' },
  useNavigation: () => ui,
}))
vi.mock('react/jsx-runtime', () => ({ jsx: ui.element, jsxs: ui.element }))
vi.mock('react/jsx-dev-runtime', () => ({ jsxDEV: ui.element }))
vi.mock('react', () => ({
  useRef: (current: unknown) => ui.refs[ui.index++] ??= { current },
  useState: (initial: typeof ui.draft | AskSession) => 'text' in initial
    ? [ui.draft, (value: typeof ui.draft) => { ui.draft = value }]
    : [ui.session ?? initial, (value: AskSession) => { ui.session = value }],
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}))

async function setup() {
  // The root test project has no JSX or Raycast types.
  const path = '../ask-natsume.tsx'
  const { default: renderCommand } = await import(path)
  ui.refs = []
  ui.draft = { text: '', tooLong: false }
  function Command() {
    ui.index = 0
    return renderCommand()
  }
  ui.push.mockClear()
  ui.deps.mockClear()
  const clock = new ManualClock()
  const channel = new FakeChannel(clock)
  const lock = { fs: new MemoryLockFs(), path: '/support/ask.lock', pid: 1, isAlive: () => true }
  ui.deps.mockReturnValue({
    clock, lock,
    resolveToken: async () => ({ token: channel.token, source: 'config' }),
    channel: { createSocket: channel.createSocket, makeId: counterIds('ask') },
  })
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
  function action(title: string) {
    return render().actions.props.children.find((item: { props?: { title: string } }) => item.props?.title === title)?.props
  }
  function act(title: string) {
    action(title).onAction()
  }
  return { clock, channel, lock, submit, render, act, action, Command }
}

it.each(['back', 'ask again', 'cancel', 'retry then back'])('drops a queued question on %s', async (route) => {
  const { clock, channel, lock, submit, render, act } = await setup()
  if (route === 'retry then back') {
    channel.mode = 'refuse'
    submit('old')
    await clock.advanceAsync(5000)
    channel.mode = 'open'
  }
  const release = await acquireLock({ ...lock, clock })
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
  await release()
  await clock.advanceAsync(500)
  submit('next')
  await clock.advanceAsync(500)
  expect(channel.accepted.map(question => question.text)).toEqual(['next'])
  ui.pop()
  await clock.advanceAsync(500)
  expect(lock.fs.files.size).toBe(0)
})

it('keeps waiting across redraws and never resends on return', async () => {
  const { clock, channel, lock, submit, render, act } = await setup()
  submit('sent')
  await clock.advanceAsync(500)
  expect(render().isLoading).toBe(true)
  await clock.advanceAsync(500)
  expect(render().isLoading).toBe(true)
  expect(render().markdown).toContain('不能撤回')
  expect(lock.fs.files.size).toBe(1)
  act(ASK_TEXTS.askAgain)
  await clock.advanceAsync(500)
  expect(lock.fs.files.size).toBe(0)
  expect(channel.accepted.map(question => question.text)).toEqual(['sent'])
})

it.each(['disconnect', 'quiet', 'server error', 'late refusal'])('offers only the received answer after %s', async (end) => {
  const { clock, channel, submit, render, action, lock } = await setup()
  submit('问题')
  await clock.advanceAsync(100)
  const socket = channel.sockets[0]!
  const parentId = channel.accepted[0]!.id
  channel.answer(socket, { text: '我先查一下', parentId })
  await clock.advanceAsync(6000)
  expect(render().isLoading).toBe(true)
  channel.answer(socket, { text: '```js\n结果🙂', parentId })
  await clock.advanceAsync(100)
  socket.push('output:gen-ai:chat:complete', { text: '问题' }, 'other')
  await clock.advanceAsync(100)
  expect(render().isLoading).toBe(true)
  if (end === 'disconnect')
    socket.dropConnection()
  if (end === 'server error')
    socket.push('error', { message: 'failed' }, parentId)
  if (end === 'late refusal')
    socket.push('error', { message: NO_CONSUMER_MESSAGE }, parentId)
  await clock.advanceAsync(ASK_LIMITS.tailMs)
  const answer = '我先查一下\n\n```js\n结果🙂'
  expect(render().markdown).toContain('已收到这些内容，还不能确认夏目是否答完。')
  expect(render().markdown).toContain(`答完。\n\n${answer}`)
  expect(action('复制已收到的内容').content).toBe(answer)
  expect(action(ASK_TEXTS.openAiri)).toBeDefined()
  expect(action(ASK_TEXTS.resend)).toBeUndefined()
  expect(action('修改问题')).toBeUndefined()
  expect(channel.accepted).toHaveLength(1)
  expect(lock.fs.files.size).toBe(0)
})

it('edits only an unsent question and submits the changed text exactly once', async () => {
  const { clock, channel, submit, render, action, lock } = await setup()
  channel.mode = 'refuse'
  const original = '  原文🙂  '
  const oldSend = submit(original)
  const oldPop = ui.push.mock.lastCall![1]
  await clock.advanceAsync(5000)
  const retry = action(ASK_TEXTS.resend).onAction
  const edit = action('修改问题').onAction
  edit()
  expect(ui.draft.text).toBe(original)
  channel.mode = 'open'
  retry()
  oldSend()
  await clock.advanceAsync(500)
  expect(channel.accepted).toHaveLength(0)
  const send = submit(' 改写🙂 ')
  send()
  oldPop()
  edit()
  await clock.advanceAsync(500)
  expect(channel.accepted.map(q => q.text)).toEqual([' 改写🙂 '])
  const socket = channel.sockets.at(-1)!
  socket.push('output:gen-ai:chat:complete', { message: { content: '答' } }, channel.accepted[0]!.id)
  await clock.advanceAsync(100)
  expect(render().markdown).not.toContain('还不能确认')
  expect(action(ASK_TEXTS.copy).content).toBe('答')
  ui.pop()
  expect(ui.draft.text).toBe('')
  expect(lock.fs.files.size).toBe(0)
})

it('ignores stale edit and retry actions while leaving a new attempt', async () => {
  const { clock, channel, submit, action, lock } = await setup()
  channel.mode = 'refuse'
  submit('旧问题')
  await clock.advanceAsync(5000)
  const edit = action('修改问题').onAction
  const retry = action(ASK_TEXTS.resend).onAction
  channel.mode = 'open'
  retry()
  retry()
  edit()
  expect(ui.draft.text).toBe('旧问题')
  ui.pop()
  expect(ui.draft.text).toBe('')
  await clock.advanceAsync(500)
  expect(channel.accepted).toHaveLength(0)
  expect(lock.fs.files.size).toBe(0)
  expect(ui.deps).toHaveBeenCalledTimes(2)
})

it('keeps oversized input in place without starting an attempt', async () => {
  const { Command, submit, channel, clock } = await setup()
  const valid = '文'.repeat(ASK_LIMITS.maxQuestionChars - 2) + '🙂'
  submit(valid + ' ')
  expect(ui.deps).not.toHaveBeenCalled()
  expect(ui.push).not.toHaveBeenCalled()
  expect(Command().props.searchText).toBe(valid + ' ')
  expect(Command().props.children.props.title).toContain('问题太长')
  submit(valid)
  await clock.advanceAsync(500)
  expect(channel.accepted.map(q => q.text)).toEqual([valid])
  ui.pop()
  await clock.advanceAsync(500)
})

it('respects a shorter channel limit before opening the answer page', async () => {
  const { submit, Command, channel, lock } = await setup()
  const deps = ui.deps()
  deps.channel.limits = { maxQuestionChars: 3 }
  submit('问🙂 ')
  expect(ui.push).not.toHaveBeenCalled()
  expect(Command().props.searchText).toBe('问🙂 ')
  expect(Command().props.children.props.title).toContain('问题太长')
  expect(channel.sockets).toHaveLength(0)
  expect(lock.fs.files.size).toBe(0)
})

it('keeps a sent question out of edit and retries only on request', async () => {
  const { submit, render, action, channel, clock, lock } = await setup()
  submit('重问')
  await clock.advanceAsync(100)
  const first = channel.sockets[0]!
  const late = first.onmessage!
  first.dropConnection()
  await clock.advanceAsync(100)
  expect(render().markdown).toContain('不会自动重发')
  expect(action('修改问题')).toBeUndefined()
  expect(channel.accepted).toHaveLength(1)
  const retry = action(ASK_TEXTS.resend).onAction
  retry()
  retry()
  await clock.advanceAsync(100)
  late({ data: JSON.stringify({ type: 'output:gen-ai:chat:complete', data: { text: '重问', message: { content: '旧' } } }) })
  await clock.advanceAsync(100)
  expect(render().isLoading).toBe(true)
  expect(render().markdown).not.toContain('旧')
  expect(channel.accepted.map(q => q.text)).toEqual(['重问', '重问'])
  expect(lock.fs.files.size).toBe(1)
  ui.pop()
  await clock.advanceAsync(100)
  expect(lock.fs.files.size).toBe(0)
  expect(ui.draft.text).toBe('')
})

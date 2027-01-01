import type { AskSession } from './ask-session'
import type { RunAskDeps } from './session'

import { expect, it, vi } from 'vitest'

import { ASK_LIMITS, NO_CONSUMER_MESSAGE } from './ask'
import { AskError } from './errors'
import { acquireLock } from './lock'
import { FakeChannel, ManualClock, MemoryLockFs, counterIds } from './test-support'
import { AFTER_SEND_NOTE, ASK_ERROR_TEXTS, ASK_TEXTS, QUEUED_TEXT } from './texts'

// Exercise the command and its actual navigation callbacks without a Raycast runtime.
const ui = vi.hoisted(() => {
  const element = (type: unknown, props: unknown) => ({ type, props })
  return {
    element,
    push: vi.fn(),
    open: vi.fn(async () => {}),
    preferences: vi.fn(),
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
  useNavigation: () => ui, openExtensionPreferences: ui.preferences,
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
  vi.clearAllMocks()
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
  function titles(): string[] {
    return render().actions.props.children.filter(Boolean).map((item: { props: { title: string } }) => item.props.title)
  }
  function action(title: string) {
    return render().actions.props.children.find((item: { props?: { title: string } }) => item.props?.title === title)?.props
  }
  function act(title: string) {
    action(title).onAction()
  }
  return { clock, channel, lock, submit, render, act, action, titles, Command }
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

const endings = ['disconnect', 'quiet', 'server error', 'late refusal']
it.each(endings.flatMap(end => [false, true].map(foreign => ({ end, foreign }))))(
  'offers only the received answer after $end (foreign completion: $foreign)', async ({ end, foreign }) => {
    const { clock, channel, submit, render, action, titles, lock } = await setup()
    submit('问题')
    await clock.advanceAsync(100)
    const socket = channel.sockets[0]!
    const parentId = channel.accepted[0]!.id
    channel.answer(socket, { text: '我先查一下', parentId })
    await clock.advanceAsync(6000)
    expect(render().isLoading).toBe(true)
    channel.answer(socket, { text: '```js\n结果🙂', parentId })
    await clock.advanceAsync(100)
    if (foreign)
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
    expect(titles()).toEqual(['复制已收到的内容', ASK_TEXTS.openAiri, ASK_TEXTS.askAgain])
    expect(action('复制已收到的内容').content).toBe(answer)
    expect(action(ASK_TEXTS.openAiri)).toBeDefined()
    expect(action(ASK_TEXTS.resend)).toBeUndefined()
    expect(action('修改问题')).toBeUndefined()
    expect(channel.accepted).toHaveLength(1)
    expect(lock.fs.files.size).toBe(0)
  },
)

it('edits only an unsent question and submits the changed text exactly once', async () => {
  const { clock, channel, submit, render, action, lock } = await setup()
  channel.mode = 'refuse'
  const original = '  原文🙂  '
  const oldSend = submit(original)
  const oldPop = ui.push.mock.lastCall![1]
  await clock.advanceAsync(5000)
  expect(action('修改问题')).toBeDefined()
  const retry = action(ASK_TEXTS.resend).onAction
  const edit = action('修改问题').onAction
  edit()
  expect(ui.draft.text).toBe(original)
  channel.mode = 'open'
  retry()
  oldSend()
  await clock.advanceAsync(5000)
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
  expect(action(ASK_TEXTS.copy)?.content).toBe('答')
  ui.pop()
  expect(ui.draft.text).toBe('')
  expect(lock.fs.files.size).toBe(0)
})

it('ignores stale edit and retry actions while leaving a new attempt', async () => {
  const { clock, channel, submit, action, lock } = await setup()
  channel.mode = 'refuse'
  submit('旧问题')
  await clock.advanceAsync(5000)
  expect(action('修改问题')).toBeDefined()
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

it.each(['not-running', 'no-model', 'no-token', 'busy'] as const)('appends edit after the existing %s actions', async (code) => {
  const { channel, clock, lock, submit, render, titles, action } = await setup()
  const deps = ui.deps()
  const release = code === 'busy' ? await acquireLock({ ...lock, clock }) : undefined
  if (code === 'not-running')
    channel.mode = 'refuse'
  if (code === 'no-model')
    deps.airiState = async () => 'no-model'
  if (code === 'no-token')
    deps.resolveToken = async () => { throw new AskError('no-token') }
  submit('问')
  await clock.advanceAsync(91_000, 250)
  expect(render().markdown).toContain(ASK_ERROR_TEXTS[code].title)
  const original = code === 'busy' ? [ASK_TEXTS.resend, ASK_TEXTS.askAgain]
    : code === 'no-token' ? [ASK_TEXTS.openPreferences, ASK_TEXTS.askAgain]
      : [ASK_TEXTS.openAiri, ASK_TEXTS.resend, ASK_TEXTS.askAgain]
  expect(titles().slice(0, original.length)).toEqual(original)
  expect(titles()).toEqual([...original, '修改问题'])
  await release?.()
  if (code === 'no-token') {
    action(ASK_TEXTS.openPreferences).onAction()
    expect(ui.preferences).toHaveBeenCalledOnce()
  }
  else {
    if (code !== 'busy') {
      await action(ASK_TEXTS.openAiri).onAction()
      expect(ui.open).toHaveBeenCalledOnce()
      expect(ui.control).toHaveBeenCalledOnce()
    }
    channel.mode = 'open'
    deps.airiState = undefined
    expect(channel.accepted).toHaveLength(0)
    action(ASK_TEXTS.resend).onAction()
    await clock.advanceAsync(100)
    expect(channel.accepted.map(q => q.text)).toEqual(['问'])
  }
  action(ASK_TEXTS.askAgain).onAction()
  await clock.advanceAsync(100)
  expect(ui.draft.text).toBe('')
  expect(lock.fs.files.size).toBe(0)
})

it.each(['connection-lost', 'no-answer', 'complete'] as const)('preserves the %s screen when lock removal fails', async (end) => {
  const { channel, clock, lock, submit, render, action } = await setup()
  const remove = vi.spyOn(lock.fs, 'remove').mockRejectedValueOnce(new Error('cleanup failed'))
  submit('问题')
  await clock.advanceAsync(100)
  const { socket, id } = channel.accepted[0]!
  if (end === 'connection-lost')
    socket.dropConnection()
  if (end === 'complete')
    channel.answer(socket, { text: '答', parentId: id, complete: true })
  await clock.advanceAsync(ASK_LIMITS.answerTimeoutMs, 250)
  expect(remove).toHaveBeenCalledOnce()
  if (end === 'complete') {
    expect(render().markdown).not.toContain('还不能确认夏目是否答完')
    expect(action(ASK_TEXTS.copy)?.content).toBe('答')
  }
  else {
    expect(render().markdown).toContain(ASK_ERROR_TEXTS[end].title)
    expect(render().markdown).toContain(AFTER_SEND_NOTE)
  }
  expect(action('修改问题')).toBeUndefined()
  expect(channel.accepted).toHaveLength(1)
  ui.pop()
  submit('下一问')
  await clock.advanceAsync(100)
  expect(channel.accepted.map(q => q.text)).toEqual(['问题', '下一问'])
  ui.pop()
  await clock.advanceAsync(100)
  expect(lock.fs.files.size).toBe(0)
})

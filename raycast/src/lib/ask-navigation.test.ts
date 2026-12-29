import type { AskSession } from './ask-session'
import type { RunAskDeps } from './session'

import { expect, it, vi } from 'vitest'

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
    text: '',
    session: undefined as AskSession | undefined,
    deps: vi.fn<() => RunAskDeps>(),
  }
})
vi.mock('../env', () => ({ askDeps: ui.deps }))
vi.mock('@raycast/api', () => ({
  Action: 'Action', ActionPanel: 'Panel', Detail: 'Detail', List: { Item: 'Item' },
  useNavigation: () => ui,
}))
vi.mock('react/jsx-runtime', () => ({ jsx: ui.element, jsxs: ui.element }))
vi.mock('react/jsx-dev-runtime', () => ({ jsxDEV: ui.element }))
vi.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (initial: string | AskSession) => typeof initial === 'string'
    ? [ui.text, (value: string) => { ui.text = value }]
    : [ui.session ?? initial, (value: AskSession) => { ui.session = value }],
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
}))

async function setup() {
  // The root test project has no JSX or Raycast types.
  const path = '../ask-natsume.tsx'
  const { default: Command } = await import(path)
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
    ui.text = text
    Command().props.children.props.actions.props.children.props.onAction()
  }
  function render() {
    const [screen] = ui.push.mock.lastCall!
    return screen.type(screen.props).props
  }
  function act(title: string) {
    render().actions.props.children.find((item: { props?: { title: string } }) => item.props?.title === title).props.onAction()
  }
  return { clock, channel, lock, submit, render, act }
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

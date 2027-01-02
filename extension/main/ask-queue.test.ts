/**
 * The questions of Raycast, from the queue to the fake official server and back, with the real channel client.
 *
 * Many of these cases were specs of the Raycast extension while it queued the questions itself with a file lock.
 * The cards that fixed it there are named in the cases.
 */
import type { AiriChatState, AskEvent } from '../shared'
import type { AskLimits } from './ask-queue'
import type { AcceptedQuestion } from './test-support'

import { describe, expect, it } from 'vitest'

import { LIMITS } from '../shared'
import { ASK_LIMITS, AskQueue } from './ask-queue'
import { createChannelClient, REPLY_LANGUAGE_RULE } from './channel-client'
import { createGuard } from './guard'
import { FakeClock, FakeOfficial, MemoryLogger } from './test-support'

const TOKEN = 'TOKEN-MARKER-9f3a61'
const QUESTION = '今天的天气怎么样？'

function counter(prefix: string): () => string {
  let count = 0
  return () => `${prefix}-${++count}`
}

interface SetupOptions {
  chineseReplies?: boolean
  config?: () => Promise<string>
  limits?: Partial<AskLimits>
}

function setup(options: SetupOptions = {}) {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const official = new FakeOfficial(clock, TOKEN)
  const reactions: string[] = []
  let state: () => Promise<AiriChatState> = async () => 'unknown'
  let channel: ReturnType<typeof createChannelClient> | undefined
  const queue = new AskQueue({
    clock,
    logger,
    channel: () => channel,
    readState: () => state(),
    makeId: counter('ask'),
    limits: options.limits,
  })
  channel = createChannelClient({
    readConfigText: options.config ?? (async () => JSON.stringify({ authToken: TOKEN })),
    createSocket: official.createSocket,
    clock,
    logger,
    guard: createGuard({ clock, logger }),
    onAssistantMessage: message => reactions.push(message.text),
    turn: queue,
    chineseReplies: options.chineseReplies,
    makeId: counter('channel'),
  })

  function ask(text = QUESTION, opened?: boolean) {
    const events: AskEvent[] = []
    const cancel = queue.submit({ text, opened }, event => events.push(event))
    return {
      events,
      cancel: () => cancel?.(),
      taken: cancel !== undefined,
      kinds: () => events.map(event => event.ask),
      end: () => events.find(event => event.ask === 'done' || event.ask === 'failed'),
      updates: () => events.flatMap(event => event.ask === 'update' ? [event.text] : []),
    }
  }

  return {
    clock,
    logger,
    official,
    queue,
    channel: channel!,
    reactions,
    ask,
    setState: (read: () => Promise<AiriChatState>) => {
      state = read
    },
    tick: (ms: number) => clock.advanceAsync(ms),
    /** The questions that the official app took. */
    sent: () => official.accepted.map(question => question.text),
  }
}

/** A channel that is connected and ready. */
async function ready(options: SetupOptions = {}) {
  const t = setup(options)
  t.channel.start()
  await t.tick(10)
  expect(t.channel.state).toBe('ready')
  return t
}

type Setup = Awaited<ReturnType<typeof ready>>

/** The answer of the stage: it has no parent id, and it echoes the question. */
function reply(t: Setup, question: AcceptedQuestion | undefined, text: string, complete = true): void {
  t.official.answer(question!.socket, { text, echo: question!.text, complete })
}

/** Answers every question that the app takes, at once. */
function answerWith(t: Setup, text: string): void {
  t.official.onAccepted = question => t.official.answer(question.socket, { text, parentId: question.id, echo: question.text, complete: true })
}

describe('ask: the way of a question', () => {
  it('sends the question once, with the text as you typed it and nothing else, and returns the answer', async () => {
    const t = await ready()
    answerWith(t, '天气很好。')
    const typed = '  MARKER-clipboard-7f3a / 天气？\n第二行  '
    const q = t.ask(typed)
    await t.tick(100)
    expect(q.events).toEqual([
      { ask: 'queued', ahead: 0 },
      { ask: 'sent' },
      { ask: 'update', text: '天气很好。' },
      { ask: 'done', text: '天气很好。', confirmed: true },
    ])
    const inputs = t.official.uplinksOfType('input:text')
    expect(inputs).toHaveLength(1)
    // Whole field by field: a field that is not listed here fails the test.
    expect(inputs[0]!.data).toEqual({ text: typed })
    expect(Object.keys(inputs[0]!).sort()).toEqual(['data', 'metadata', 'route', 'type'])
    expect((inputs[0] as unknown as { route: unknown }).route).toEqual({ delivery: { required: true } })
    expect(t.official.sockets).toHaveLength(1)
  })

  it('sends no question when nobody asks', async () => {
    const t = await ready()
    await t.tick(100_000)
    expect(t.official.uplinksOfType('input:text')).toEqual([])
  })

  it('shows the first message at once, joins the messages of a turn, and ends on `complete`', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    reply(t, t.official.accepted[0], '我去查一下。', false)
    expect(q.updates()).toEqual(['我去查一下。'])
    expect(q.end()).toBeUndefined()
    await t.tick(6000)
    reply(t, t.official.accepted[0], '查到了：晴。')
    expect(q.end()).toEqual({ ask: 'done', text: '我去查一下。\n\n查到了：晴。', confirmed: true })
  })

  it('ends with what it has, unconfirmed, when no `complete` comes', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    reply(t, t.official.accepted[0], '一段', false)
    await t.tick(ASK_LIMITS.tailMs)
    expect(q.end()).toEqual({ ask: 'done', text: '一段', confirmed: false })
  })

  it('removes the marks for the stage, and reads only the text parts', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    const { socket, id } = t.official.accepted[0]!
    socket.push('output:gen-ai:chat:message', { message: { role: 'assistant', content: [{ type: 'image' }, { type: 'text', text: '<|ACT {"emotion":"happy"}|>好的' }] } }, id)
    socket.push('output:gen-ai:chat:complete', {}, id)
    expect(q.updates()).toEqual(['好的'])
  })

  it('reads a frame of a long chat, which her reaction leaves alone', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    const { socket, id } = t.official.accepted[0]!
    const history = '旧'.repeat(LIMITS.channelFrameBytes)
    socket.push('output:gen-ai:chat:message', { 'message': { role: 'assistant', content: '长' }, 'gen-ai:chat': { composedMessage: history } }, id)
    socket.push('output:gen-ai:chat:complete', { 'gen-ai:chat': { composedMessage: history } }, id)
    expect(q.end()).toEqual({ ask: 'done', text: '长', confirmed: true })
    expect(t.reactions).toEqual([])
    // With no question, such a frame is dropped as before.
    socket.push('output:gen-ai:chat:message', { message: { content: history } })
    expect(t.logger.text).toContain('channel-frame-dropped')
  })

  it('says that a frame is too large also for a question, after the send', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    t.official.accepted[0]!.socket.receiveText('x'.repeat(LIMITS.turnFrameChars + 1))
    expect(q.end()).toEqual({ ask: 'failed', code: 'frame-too-large', afterSend: true })
  })
})

describe('ask: two turns do not mix', () => {
  it('takes only the answer of its own question', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    const { socket, id, text } = t.official.accepted[0]!
    t.official.answer(socket, { text: '别人的回答', parentId: 'other-event', echo: '别的问题' })
    // A turn that was typed in the chat of AIRI has no input and no parent.
    t.official.answer(socket, { text: '官方窗口里那一轮', complete: true })
    t.official.answer(socket, { text: '我自己的话', role: 'user', parentId: id })
    t.official.answer(socket, { text: '我的回答', echo: text.trim(), complete: true })
    expect(q.updates()).toEqual(['我的回答'])
    expect(q.end()).toMatchObject({ ask: 'done', text: '我的回答' })
  })

  it('does not take a message before its own question is out', async () => {
    const t = setup()
    t.official.mode = 'hang'
    t.channel.start()
    const q = t.ask()
    await t.tick(100)
    t.official.sockets[0]!.push('output:gen-ai:chat:message', { message: { role: 'assistant', content: '早到的' } })
    expect(q.updates()).toEqual([])
    expect(q.end()).toBeUndefined()
  })
})

describe('ask: a mark that the model wrote wrong (PRO-1583)', () => {
  const HEAD = '<|ACT {"emotion":"neutral"}'
  const REPLY = '纸船顺着小溪漂走了。'
  const broken = (speech: string) => ({ message: { role: 'assistant', content: '', categorization: { speech, reasoning: '虚构的思考内容' } } })

  async function answered(events: Array<'message' | 'complete'>, speech: string) {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    const { socket, id } = t.official.accepted[0]!
    for (const event of events)
      socket.push(`output:gen-ai:chat:${event}`, broken(speech), id)
    return { t, q }
  }

  it.each(['|>', '>', '|', ''])('shows the reply once after a mark that ends with "%s"', async (close) => {
    const { q } = await answered(['message', 'complete'], `${HEAD}${close}${REPLY}`)
    expect(q.updates()).toEqual([REPLY])
    expect(q.end()).toEqual({ ask: 'done', text: REPLY, confirmed: true })
  })

  it('reads it from `complete` alone', async () => {
    const { q } = await answered(['complete'], `${HEAD}>${REPLY}`)
    expect(q.end()).toEqual({ ask: 'done', text: REPLY, confirmed: true })
  })

  it('says at once that a finished turn has no content, and shows no reasoning', async () => {
    const { t, q } = await answered(['message', 'complete'], '')
    expect(q.end()).toEqual({ ask: 'failed', code: 'empty-answer', afterSend: true })
    expect(q.updates()).toEqual([])
    expect(t.logger.text).not.toContain('虚构的思考内容')
  })

  // PRO-1584 is not done: a wrong mark in the middle still leaves only the text before it. This records it.
  it('shows the text before a wrong mark in the middle of a reply, as before (PRO-1584 is open)', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    const { socket, id } = t.official.accepted[0]!
    socket.push('output:gen-ai:chat:complete', { message: { role: 'assistant', content: '前半句。', categorization: { speech: `前半句。${HEAD}>后半句。` } } }, id)
    expect(q.end()).toEqual({ ask: 'done', text: '前半句。', confirmed: true })
  })
})

describe('ask: one question at a time (PRO-1539)', () => {
  it('asks three questions in their order, each one time, and says how many are ahead', async () => {
    const t = await ready()
    const first = t.ask('一')
    const second = t.ask('二')
    const third = t.ask('三')
    await t.tick(5000)
    expect(t.sent()).toEqual(['一'])
    expect(second.events).toEqual([{ ask: 'queued', ahead: 1 }])
    expect(third.events).toEqual([{ ask: 'queued', ahead: 2 }])
    reply(t, t.official.accepted[0], '答一')
    await t.tick(100)
    expect(t.sent()).toEqual(['一', '二'])
    expect(third.events.at(-1)).toEqual({ ask: 'queued', ahead: 1 })
    reply(t, t.official.accepted[1], '答二')
    await t.tick(100)
    reply(t, t.official.accepted[2], '答三')
    expect(t.sent()).toEqual(['一', '二', '三'])
    expect([first, second, third].map(q => q.end())).toMatchObject([{ text: '答一' }, { text: '答二' }, { text: '答三' }])
  })

  it('keeps a question waiting behind a slow answer, and does not give up on it', async () => {
    const t = await ready()
    t.ask('一')
    const second = t.ask('二')
    await t.tick(100)
    reply(t, t.official.accepted[0], '还在写', false)
    await t.tick(ASK_LIMITS.tailMs - 1000)
    expect(t.sent()).toEqual(['一'])
    expect(second.end()).toBeUndefined()
    await t.tick(2000)
    expect(t.sent()).toEqual(['一', '二'])
  })

  it('goes on with the third question when the second one is taken back', async () => {
    const t = await ready()
    t.ask('一')
    const second = t.ask('二')
    const third = t.ask('三')
    second.cancel()
    await t.tick(100)
    expect(third.events.at(-1)).toEqual({ ask: 'queued', ahead: 1 })
    reply(t, t.official.accepted[0], '答一')
    await t.tick(100)
    expect(t.sent()).toEqual(['一', '三'])
  })

  it('asks the next one at once when a question that is out is taken back, and does not mix their answers', async () => {
    const t = await ready()
    const first = t.ask('一')
    const second = t.ask('二')
    await t.tick(100)
    first.cancel()
    await t.tick(100)
    expect(t.sent()).toEqual(['一', '二'])
    reply(t, t.official.accepted[0], '迟到的答一')
    expect(second.updates()).toEqual([])
    reply(t, t.official.accepted[1], '答二')
    expect(second.end()).toMatchObject({ text: '答二' })
    expect(first.end()).toBeUndefined()
  })

  it('turns a question away when too many wait', async () => {
    const t = await ready({ limits: { maxWaiting: 2 } })
    expect([t.ask('一'), t.ask('二'), t.ask('三')].map(q => q.taken)).toEqual([true, true, true])
    const fourth = t.ask('四')
    expect(fourth.taken).toBe(false)
    expect(fourth.events).toEqual([])
  })
})

describe('ask: a question that is taken back before it is sent (PRO-1512, PRO-1524)', () => {
  it.each(['first read', 'recheck delay', 'second read'])('lets the next one go at once when it is taken back during the %s', async (stage) => {
    const t = await ready()
    let settle!: (state: 'idle') => void
    let refuse!: (error: Error) => void
    const pending = new Promise<'idle'>((resolve, reject) => {
      settle = resolve
      refuse = reject
    })
    let reads = 0
    let old = true
    t.setState(async () => {
      if (!old)
        return 'unknown'
      reads += 1
      return reads === 1 && stage !== 'first read' ? 'no-session' : pending
    })
    const first = t.ask('旧')
    await t.tick(stage === 'second read' ? ASK_LIMITS.blockedRecheckMs : 100)
    expect(reads).toBe(stage === 'second read' ? 2 : 1)
    t.ask('新')
    old = false
    first.cancel()
    await t.tick(100)
    expect(t.sent()).toEqual(['新'])
    if (stage === 'first read')
      settle('idle')
    // In 'recheck delay' nobody reads `pending`, so a reject of it would have no handler.
    else if (stage === 'second read')
      refuse(new Error('late'))
    await t.tick(ASK_LIMITS.blockedRecheckMs * 2)
    expect(t.sent()).toEqual(['新'])
    expect(first.end()).toBeUndefined()
  })

  it('never sends a question that was taken back while it waited for the channel', async () => {
    const t = setup()
    t.official.mode = 'refuse'
    t.channel.start()
    const q = t.ask('旧')
    await t.tick(5000)
    q.cancel()
    t.official.mode = 'open'
    await t.tick(60_000)
    expect(t.sent()).toEqual([])
  })
})

describe('ask: a cold start', () => {
  it('sends the question again while nobody takes it, and the one that is taken is sent once', async () => {
    const t = await ready()
    t.official.consumers = false
    const q = t.ask()
    await t.tick(5000)
    expect(q.kinds().filter(kind => kind !== 'sent' && kind !== 'queued')).not.toContain('failed')
    expect(q.events.at(-1)).toEqual({ ask: 'waiting-ready' })
    t.official.consumers = true
    await t.tick(2000)
    await t.tick(20_000)
    expect(t.sent()).toEqual([QUESTION])
    expect(q.events.at(-1)).toEqual({ ask: 'sent' })
  })

  it('gives up after 30 s with "not ready", and nothing was taken', async () => {
    const t = await ready()
    t.official.consumers = false
    const q = t.ask()
    await t.tick(ASK_LIMITS.readyWaitMs + 2000)
    expect(q.end()).toEqual({ ask: 'failed', code: 'not-ready', afterSend: false })
    expect(t.official.refused.length).toBeGreaterThan(20)
    const tries = t.official.refused.length
    await t.tick(60_000)
    expect(t.official.refused).toHaveLength(tries)
    // A refusal is no fault of the connection.
    expect(t.logger.text).not.toContain('channel-server-error')
  })

  it('waits for the channel, asks it to connect without its long wait, and sends once', async () => {
    const t = setup()
    t.official.mode = 'refuse'
    t.channel.start()
    await t.tick(60_000)
    const q = t.ask()
    await t.tick(100)
    expect(q.events.at(-1)).toEqual({ ask: 'waiting-ready' })
    t.official.mode = 'open'
    // The wait of the client would be 30 s by now.
    await t.tick(ASK_LIMITS.hurryMs + 1500)
    expect(t.sent()).toEqual([QUESTION])
  })

  it('says "not ready" when the channel never comes', async () => {
    const t = setup()
    t.official.mode = 'hang'
    t.channel.start()
    const q = t.ask()
    await t.tick(ASK_LIMITS.readyWaitMs + 2000)
    expect(q.end()).toEqual({ ask: 'failed', code: 'not-ready', afterSend: false })
  })

  it.each([
    ['bad-token', async () => JSON.stringify({ authToken: 'another' })],
    ['no-token', async () => { throw new Error('missing') }],
    ['unsupported-config', async () => JSON.stringify({ authToken: TOKEN, tlsConfig: {} })],
  ])('says "%s" within seconds', async (code, config) => {
    const t = setup({ config })
    t.channel.start()
    const q = t.ask()
    await t.tick(ASK_LIMITS.hurryMs + 2000)
    expect(q.end()).toEqual({ ask: 'failed', code, afterSend: false })
    expect(t.sent()).toEqual([])
    expect(t.logger.text).not.toContain(TOKEN)
  })
})

describe('ask: a question that is out is never sent again', () => {
  it('says that the connection was lost before an answer', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    t.official.sockets[0]!.drop()
    expect(q.end()).toEqual({ ask: 'failed', code: 'connection-lost', afterSend: true })
    await t.tick(60_000)
    expect(t.sent()).toEqual([QUESTION])
  })

  it('keeps what it has when the connection breaks after a message', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    reply(t, t.official.accepted[0], '半句', false)
    t.official.sockets[0]!.drop()
    expect(q.end()).toEqual({ ask: 'done', text: '半句', confirmed: false })
  })

  it('does not send again after a server error about the question', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(100)
    const { socket, id } = t.official.accepted[0]!
    socket.push('error', { message: 'failed' }, id)
    expect(q.end()).toEqual({ ask: 'failed', code: 'server-error', afterSend: true })
    await t.tick(60_000)
    expect(t.sent()).toEqual([QUESTION])
  })

  it('waits 90 s for the answer, says so, and does not send again', async () => {
    const t = await ready()
    const q = t.ask()
    await t.tick(ASK_LIMITS.answerTimeoutMs - 1000)
    expect(q.end()).toBeUndefined()
    await t.tick(2000)
    expect(q.end()).toEqual({ ask: 'failed', code: 'no-answer', afterSend: true })
    await t.tick(60_000)
    expect(t.sent()).toEqual([QUESTION])
  })
})

describe('ask: the extension stops or starts again', () => {
  it('fails a question that did not go, and never sends it later; one that is out is not sent again', async () => {
    const t = await ready()
    const first = t.ask('一')
    const second = t.ask('二')
    await t.tick(100)
    t.queue.dispose()
    expect(first.end()).toEqual({ ask: 'failed', code: 'restarted', afterSend: true })
    expect(second.end()).toEqual({ ask: 'failed', code: 'restarted', afterSend: false })
    await t.tick(120_000)
    expect(t.sent()).toEqual(['一'])
    expect(t.ask('三').end()).toEqual({ ask: 'failed', code: 'restarted', afterSend: false })
  })
})

describe('ask: a turn that fails in the official app', () => {
  /** The state for the check before the send, then the state of each later time. */
  function states(t: Setup, before: AiriChatState, later: (now: number) => AiriChatState): () => number {
    let reads = 0
    t.setState(async () => {
      reads += 1
      return reads === 1 ? before : later(t.clock.now())
    })
    return () => reads
  }

  it('is said shortly after it stops answering, and the question is not sent again', async () => {
    const t = await ready()
    states(t, 'idle', now => now < 5000 ? 'answering' : 'idle')
    const q = t.ask()
    await t.tick(15_000)
    expect(q.end()).toEqual({ ask: 'failed', code: 'airi-failed', afterSend: true })
    expect(t.sent()).toEqual([QUESTION])
  })

  it('is said after a longer time when no answering was seen', async () => {
    const t = await ready()
    states(t, 'idle', () => 'idle')
    const q = t.ask()
    await t.tick(ASK_LIMITS.idleMs)
    expect(q.end()).toBeUndefined()
    await t.tick(3 * ASK_LIMITS.statePollMs)
    expect(q.end()).toMatchObject({ code: 'airi-failed' })
  })

  it('takes the longer time when another turn ran before the question', async () => {
    const t = await ready()
    states(t, 'answering', now => now < 5000 ? 'answering' : 'idle')
    const q = t.ask()
    await t.tick(25_000)
    expect(q.end()).toBeUndefined()
  })

  it('waits for an answer that comes after a long tool call, and while the app prepares the turn', async () => {
    const t = await ready()
    states(t, 'idle', now => now < 25_000 ? 'idle' : 'answering')
    const q = t.ask()
    await t.tick(70_000)
    expect(q.end()).toBeUndefined()
    reply(t, t.official.accepted[0], '在。')
    expect(q.end()).toMatchObject({ ask: 'done', text: '在。' })
  })

  it('never counts an unknown state, and stops asking after the end', async () => {
    const t = await ready()
    const reads = states(t, 'unknown', () => 'unknown')
    const q = t.ask()
    await t.tick(ASK_LIMITS.answerTimeoutMs + 1000)
    expect(q.end()).toMatchObject({ code: 'no-answer' })
    const asked = reads()
    await t.tick(10_000)
    expect(reads()).toBe(asked)
  })
})

describe('ask: the check before a question is sent', () => {
  async function checked(states: AiriChatState[], opened?: boolean) {
    const t = await ready()
    t.setState(async () => states.shift() ?? 'answering')
    const q = t.ask(QUESTION, opened)
    await t.tick(ASK_LIMITS.blockedRecheckMs + 200)
    return { t, q }
  }

  it.each(['no-model', 'no-session'] as const)('does not send the question with %s, and says so within seconds', async (state) => {
    const { t, q } = await checked([state, state])
    expect(q.end()).toEqual({ ask: 'failed', code: state, afterSend: false })
    expect(t.official.uplinksOfType('input:text')).toEqual([])
  })

  it('sends the question when the second look is no longer blocked', async () => {
    const { t } = await checked(['no-session', 'idle'])
    expect(t.sent()).toEqual([QUESTION])
  })

  it('does not refuse a question for the chat of an app that was just opened', async () => {
    const { t, q } = await checked(['no-model', 'no-model'], true)
    expect(q.end()).toBeUndefined()
    expect(t.sent()).toEqual([QUESTION])
  })

  it('sends the question when the state cannot be read', async () => {
    const t = await ready()
    t.setState(async () => {
      throw new Error('no page')
    })
    t.ask()
    await t.tick(100)
    expect(t.sent()).toEqual([QUESTION])
  })
})

describe('ask: the rule about Chinese replies (PRO-1596)', () => {
  const tail = (t: Setup, count: number) => t.official.sockets.at(-1)!.uplink.slice(-count)

  it('goes up right before the question, on the same connection', async () => {
    const t = await ready({ chineseReplies: true })
    t.ask()
    await t.tick(100)
    expect(tail(t, 2).map(event => event.type)).toEqual(['context:update', 'input:text'])
    expect(tail(t, 2)[0]!.data.text).toBe(REPLY_LANGUAGE_RULE)
  })

  it('does not go up while the switch is off', async () => {
    const t = await ready({ chineseReplies: false })
    t.ask()
    await t.tick(100)
    expect(t.sent()).toEqual([QUESTION])
    expect(t.official.uplinksOfType('context:update')).toEqual([])
  })

  it('goes up before the first question after a new connection', async () => {
    const t = await ready({ chineseReplies: true })
    t.official.sockets[0]!.drop()
    t.ask()
    await t.tick(5000)
    expect(t.official.sockets.length).toBeGreaterThan(1)
    expect(tail(t, 2).map(event => event.type)).toEqual(['context:update', 'input:text'])
  })

  it('can be turned off while a question waits for its answer, which still arrives', async () => {
    const t = await ready({ chineseReplies: true })
    const q = t.ask()
    await t.tick(100)
    t.channel.setChineseReplies(false)
    await t.tick(100)
    expect(t.official.sockets).toHaveLength(2)
    expect(q.end()).toBeUndefined()
    t.official.answer(t.official.sockets[1]!, { text: '在。', echo: QUESTION, complete: true })
    expect(q.end()).toMatchObject({ ask: 'done', text: '在。' })
    expect(t.sent()).toEqual([QUESTION])
  })
})

describe('ask: what must not leak', () => {
  it('has no question, no answer, and no token in the log', async () => {
    const t = await ready()
    answerWith(t, '答案正文')
    t.ask()
    await t.tick(100)
    t.official.onAccepted = undefined
    t.ask('另一个问题正文')
    await t.tick(120_000)
    t.official.consumers = false
    t.ask('第三个问题正文')
    await t.tick(120_000)
    for (const text of [QUESTION, '另一个问题正文', '第三个问题正文', '答案正文', TOKEN])
      expect(t.logger.text).not.toContain(text)
  })
})

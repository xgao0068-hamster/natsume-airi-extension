import type { AskOptions, AskPhase, AskResult } from './ask'
import type { AskError } from './errors'

import { describe, expect, it } from 'vitest'

import { ALLOWED_UPLINK, ASK_LIMITS, CLIENT_ID, askNatsume, decodeFrame } from './ask'
import { FakeChannel, ManualClock, counterIds, flushPromises } from './test-support'

const TOKEN = 'secret-token-0123'
const QUESTION = '今天的天气怎么样？'

interface Harness {
  clock: ManualClock
  channel: FakeChannel
  logs: string[]
  phases: AskPhase[]
  updates: string[]
  controller: AbortController
  outcome: { result?: AskResult, error?: AskError, settled: boolean }
  /** Moves the clock and lets the promises run. */
  tick: (ms: number) => Promise<void>
}

function start(text = QUESTION, overrides: Partial<AskOptions> = {}, setup?: (channel: FakeChannel) => void): Harness {
  const clock = new ManualClock()
  const channel = new FakeChannel(clock, TOKEN)
  setup?.(channel)
  const logs: string[] = []
  const phases: AskPhase[] = []
  const updates: string[] = []
  const controller = new AbortController()
  const outcome: Harness['outcome'] = { settled: false }
  const promise = askNatsume({
    text,
    token: TOKEN,
    createSocket: channel.createSocket,
    clock,
    makeId: counterIds(),
    signal: controller.signal,
    onPhase: phase => phases.push(phase),
    onUpdate: answer => updates.push(answer),
    log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields ?? {})}`),
    ...overrides,
  })
  promise.then(
    (result) => {
      outcome.result = result
      outcome.settled = true
    },
    (error: AskError) => {
      outcome.error = error
      outcome.settled = true
    },
  )
  return {
    clock,
    channel,
    logs,
    phases,
    updates,
    controller,
    outcome,
    tick: async (ms) => {
      // The code under test has no await between its timers, so the clock may jump.
      clock.advance(ms)
      await flushPromises()
    },
  }
}

/** Answers every accepted question at once with a message that carries the id of the question. */
function answerWith(channel: FakeChannel, text: string, complete = true): void {
  channel.onAccepted = (socket, question) => channel.answer(socket, { text, parentId: question.id, echo: question.text, complete })
}

describe('ask: the way of a question', () => {
  it('logs in, sends the question once, and returns the answer', async () => {
    const t = start(QUESTION, {}, channel => answerWith(channel, '天气很好。'))
    await t.tick(10)
    expect(t.outcome.result).toEqual({ text: '天气很好。', parts: 1, confirmed: true })
    expect(t.channel.accepted).toHaveLength(1)
    expect(t.channel.accepted[0]?.text).toBe(QUESTION)
    expect(t.channel.sockets).toHaveLength(1)
    expect(t.phases).toEqual(['connecting', 'authenticating', 'waiting-answer', 'receiving'])
  })

  it('connects to the loopback address only, on the port of the preferences', async () => {
    const t = start(QUESTION, { port: 7777 }, channel => answerWith(channel, 'ok'))
    await t.tick(10)
    expect(t.channel.sockets.map(socket => socket.url)).toEqual(['ws://127.0.0.1:7777/ws'])
    const defaults = start(QUESTION, {}, channel => answerWith(channel, 'ok'))
    await defaults.tick(10)
    expect(defaults.channel.sockets.map(socket => socket.url)).toEqual(['ws://127.0.0.1:6121/ws'])
  })

  it('logs in without a second authenticate when the server has no token', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.authMode = 'pre-authenticated'
      answerWith(channel, 'hi')
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('hi')
    expect(t.channel.accepted).toHaveLength(1)
  })

  it('shows the first message at once and ends on `complete`', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => channel.answer(socket, { text: 'first', parentId: question.id })
    })
    await t.tick(5)
    expect(t.updates).toEqual(['first'])
    expect(t.outcome.settled).toBe(false)
    // No `complete`: a quiet time ends the turn.
    await t.tick(ASK_LIMITS.tailMs + 5)
    expect(t.outcome.result).toEqual({ text: 'first', parts: 1, confirmed: false })
  })

  it('joins the messages of a turn that has more than one (after a tool call)', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        channel.answer(socket, { text: '我查一下。', parentId: question.id })
        channel.answer(socket, { text: '晴，22 度。', parentId: question.id, complete: true })
      }
    })
    await t.tick(10)
    expect(t.outcome.result).toEqual({ text: '我查一下。\n\n晴，22 度。', parts: 2, confirmed: true })
  })

  it('does not cut a long answer', async () => {
    const long = '长'.repeat(30_000)
    const t = start(QUESTION, {}, channel => answerWith(channel, long))
    await t.tick(10)
    expect(t.outcome.result?.text).toBe(long)
  })

  it('removes the marks for the stage from the answer', async () => {
    const t = start(QUESTION, {}, channel => answerWith(channel, '好的<|ACT {"expression":{"name":"smile"}}|>，没问题。'))
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('好的，没问题。')
  })

  it('reads an answer that is a list of parts, and only its text parts', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        socket.push('output:gen-ai:chat:message', {
          message: { role: 'assistant', content: [{ type: 'text', text: '甲' }, { type: 'image_url', image_url: 'x' }, { type: 'text', text: '乙' }] },
        }, question.id)
        socket.push('output:gen-ai:chat:complete', { message: { role: 'assistant', content: 'unused' }, toolCalls: [], usage: {} }, question.id)
      }
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('甲乙')
  })

  it('answers the heartbeat of the server, and pings every 15 seconds while it waits', async () => {
    const t = start()
    await t.tick(10)
    const socket = t.channel.sockets[0]
    socket?.push('transport:connection:heartbeat', { kind: 'ping', message: 'ping', at: 1 })
    await t.tick(10)
    const kinds = () => t.channel.uplinksOfType('transport:connection:heartbeat').map(frame => frame.data.kind)
    expect(kinds()).toEqual(['pong'])
    await t.tick(ASK_LIMITS.heartbeatMs)
    expect(kinds()).toContain('ping')
    await t.tick(ASK_LIMITS.heartbeatMs)
    expect(kinds().filter(kind => kind === 'ping')).toHaveLength(2)
  })

  it('refuses a question that is empty, too long, or has no token, before it opens a socket', async () => {
    for (const [text, token, code] of [['   ', TOKEN, 'empty'], ['x'.repeat(ASK_LIMITS.maxQuestionChars + 1), TOKEN, 'too-long'], ['ok', ' ', 'no-token']] as const) {
      const t = start(text, { token })
      await flushPromises()
      expect(t.outcome.error?.code).toBe(code)
      expect(t.channel.sockets).toHaveLength(0)
    }
  })
})

describe('ask: only the user text goes up', () => {
  it('sends exactly the login and input:text, with the fixed envelope, and nothing else of its own', async () => {
    const t = start(QUESTION, {}, channel => answerWith(channel, 'ok'))
    await t.tick(10)
    const types = t.channel.uplinks.map(entry => entry.frame.type)
    expect(types).toEqual(['module:authenticate', 'input:text'])
    for (const type of types)
      expect(ALLOWED_UPLINK as readonly string[]).toContain(type)

    // Whole frames, compared field by field. A field that is not listed here fails the test.
    expect(t.channel.uplinksOfType('module:authenticate')).toEqual([{
      type: 'module:authenticate',
      data: { token: TOKEN },
      metadata: { source: { kind: 'plugin', id: 'id-1', plugin: { id: CLIENT_ID } }, event: { id: 'id-2' } },
    }])
    expect(t.channel.uplinksOfType('input:text')).toEqual([{
      type: 'input:text',
      data: { text: QUESTION },
      metadata: { source: { kind: 'plugin', id: 'id-1', plugin: { id: CLIENT_ID } }, event: { id: 'id-3' } },
      route: { delivery: { required: true } },
    }])
  })

  it('has no field for the clipboard, the selected text, a window title, or an app name', async () => {
    // No answer yet, so the client waits and sends its heartbeat.
    const t = start()
    await t.tick(ASK_LIMITS.heartbeatMs + 10)
    expect(t.outcome.settled).toBe(false)
    // Every key of every frame that went up, with its path.
    const paths = new Set<string>()
    function walk(value: unknown, path: string): void {
      if (typeof value === 'object' && value !== null) {
        for (const [key, inner] of Object.entries(value)) {
          paths.add(`${path}.${key}`)
          walk(inner, `${path}.${key}`)
        }
      }
    }
    for (const entry of t.channel.uplinks)
      walk(entry.frame, entry.frame.type)
    expect([...paths].sort()).toEqual([
      'input:text.data',
      'input:text.data.text',
      'input:text.metadata',
      'input:text.metadata.event',
      'input:text.metadata.event.id',
      'input:text.metadata.source',
      'input:text.metadata.source.id',
      'input:text.metadata.source.kind',
      'input:text.metadata.source.plugin',
      'input:text.metadata.source.plugin.id',
      'input:text.route',
      'input:text.route.delivery',
      'input:text.route.delivery.required',
      'input:text.type',
      'module:authenticate.data',
      'module:authenticate.data.token',
      'module:authenticate.metadata',
      'module:authenticate.metadata.event',
      'module:authenticate.metadata.event.id',
      'module:authenticate.metadata.source',
      'module:authenticate.metadata.source.id',
      'module:authenticate.metadata.source.kind',
      'module:authenticate.metadata.source.plugin',
      'module:authenticate.metadata.source.plugin.id',
      'module:authenticate.type',
      'transport:connection:heartbeat.data',
      'transport:connection:heartbeat.data.at',
      'transport:connection:heartbeat.data.kind',
      'transport:connection:heartbeat.data.message',
      'transport:connection:heartbeat.metadata',
      'transport:connection:heartbeat.metadata.event',
      'transport:connection:heartbeat.metadata.event.id',
      'transport:connection:heartbeat.metadata.source',
      'transport:connection:heartbeat.metadata.source.id',
      'transport:connection:heartbeat.metadata.source.kind',
      'transport:connection:heartbeat.metadata.source.plugin',
      'transport:connection:heartbeat.metadata.source.plugin.id',
      'transport:connection:heartbeat.type',
    ])
    // The text of the user is on the wire once, and the token once.
    const wire = t.channel.allUplinkText()
    expect(wire.split(QUESTION)).toHaveLength(2)
    expect(wire.split(TOKEN)).toHaveLength(2)
  })

  it('sends nothing but what the user typed, also when the text looks like a marker', async () => {
    const marker = 'MARKER-clipboard-7f3a / MARKER-window-title-91bc'
    const t = start(marker, {}, channel => answerWith(channel, 'ok'))
    await t.tick(10)
    expect(t.channel.accepted[0]?.text).toBe(marker)
    // Nothing else of the wire has a part of a marker.
    // Only the frames: an entry also holds its socket, which points back to the channel.
    const others = t.channel.uplinks.filter(entry => entry.frame.type !== 'input:text').map(entry => entry.frame)
    expect(JSON.stringify(others)).not.toContain('MARKER')
  })
})

describe('ask: the timeouts', () => {
  it('gives up connecting after 3 tries: at 0 s, 3.5 s, and 8 s, each with a 3 s timeout', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.mode = 'hang'
    })
    await t.tick(10_999)
    expect(t.outcome.settled).toBe(false)
    expect(t.channel.sockets.map(socket => socket.createdAt)).toEqual([0, 3500, 8000])
    await t.tick(2)
    expect(t.outcome.error?.code).toBe('not-running')
    expect(t.outcome.error?.afterSend).toBe(false)
    expect(t.channel.uplinks).toHaveLength(0)
  })

  it('tries again when the connection is refused, with the same waits', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.mode = 'refuse'
    })
    await t.tick(2100)
    expect(t.channel.sockets.map(socket => socket.createdAt)).toEqual([0, 500, 2000])
    expect(t.outcome.error?.code).toBe('not-running')
  })

  it('connects at the second try when AIRI comes up in between', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.mode = 'refuse'
      answerWith(channel, 'ok')
    })
    await t.tick(100)
    t.channel.mode = 'open'
    await t.tick(500)
    expect(t.outcome.result?.text).toBe('ok')
    expect(t.channel.accepted).toHaveLength(1)
  })

  it('gives up the login after 5 s per try and never sends the question', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.authMode = 'silent'
    })
    // Tries at 0 s, 5.5 s, 12 s. The third ends at 17 s.
    await t.tick(16_999)
    expect(t.outcome.settled).toBe(false)
    expect(t.channel.sockets.map(socket => socket.createdAt)).toEqual([0, 5500, 12_000])
    await t.tick(2)
    expect(t.outcome.error?.code).toBe('auth-timeout')
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(0)
  })

  it('stops at once on a wrong token, without a second try, and does not repeat the token', async () => {
    const t = start(QUESTION, { token: 'a-wrong-token-9999' })
    await t.tick(50)
    expect(t.outcome.error?.code).toBe('bad-token')
    expect(t.channel.sockets).toHaveLength(1)
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(0)
    expect(`${t.outcome.error?.message} ${t.logs.join('\n')}`).not.toContain('a-wrong-token-9999')
  })

  it('waits 90 s for the answer, says so, and does not send again', async () => {
    const t = start()
    await t.tick(89_000)
    expect(t.outcome.settled).toBe(false)
    await t.tick(1100)
    expect(t.outcome.error?.code).toBe('no-answer')
    expect(t.outcome.error?.afterSend).toBe(true)
    expect(t.channel.accepted).toHaveLength(1)
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(1)
    expect(t.channel.sockets).toHaveLength(1)
  })
})

describe('ask: a cold start', () => {
  it('sends the question again while no consumer takes it, and the one that is taken is sent once', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.consumers = false
      answerWith(channel, '醒了。')
    })
    await t.tick(3200)
    expect(t.outcome.settled).toBe(false)
    expect(t.phases).toContain('waiting-ready')
    expect(t.channel.refused.length).toBeGreaterThanOrEqual(3)
    expect(t.channel.accepted).toHaveLength(0)
    t.channel.consumers = true
    await t.tick(1500)
    expect(t.outcome.result?.text).toBe('醒了。')
    expect(t.channel.accepted).toHaveLength(1)
    // Every refused one had its own id, and no one was taken twice.
    const ids = t.channel.uplinksOfType('input:text').map(frame => frame.metadata.event.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(t.channel.sockets).toHaveLength(1)
  })

  it('gives up after 30 s with "not ready" and nothing was taken', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.consumers = false
    })
    await t.tick(ASK_LIMITS.readyWaitMs + 2000)
    expect(t.outcome.error?.code).toBe('not-ready')
    expect(t.outcome.error?.afterSend).toBe(false)
    expect(t.channel.accepted).toHaveLength(0)
  })

  it('asks for a required delivery in every send', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.consumers = false
    })
    await t.tick(3000)
    for (const frame of t.channel.uplinksOfType('input:text'))
      expect(frame.route).toEqual({ delivery: { required: true } })
  })
})

describe('ask: a question that is out is never sent again', () => {
  it('does not send again when the connection breaks before the answer', async () => {
    const t = start()
    await t.tick(100)
    expect(t.channel.accepted).toHaveLength(1)
    t.channel.sockets[0]?.dropConnection()
    await t.tick(60_000)
    expect(t.outcome.error?.code).toBe('connection-lost')
    expect(t.outcome.error?.afterSend).toBe(true)
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(1)
    expect(t.channel.sockets).toHaveLength(1)
  })

  it('keeps what it has when the connection breaks after a message', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => channel.answer(socket, { text: '半句', parentId: question.id })
    })
    await t.tick(10)
    t.channel.sockets[0]?.dropConnection()
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('半句')
    expect(t.outcome.result?.confirmed).toBe(false)
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(1)
  })

  it('does not send again after a server error about the question', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => socket.push('error', { message: 'something else' }, question.id)
    })
    await t.tick(10_000)
    expect(t.outcome.error?.code).toBe('server-error')
    expect(t.outcome.error?.afterSend).toBe(true)
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(1)
    // The text of the server error is not in the logs.
    expect(t.logs.join('\n')).not.toContain('something else')
  })

  it('does not send again when the user cancels after the send', async () => {
    const t = start()
    await t.tick(100)
    t.controller.abort()
    await t.tick(60_000)
    expect(t.outcome.error?.code).toBe('aborted')
    expect(t.outcome.error?.afterSend).toBe(true)
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(1)
    expect(t.clock.pendingTimers).toBe(0)
  })

  it('a cancel before the send says the question did not go out', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.consumers = false
    })
    await t.tick(1500)
    t.controller.abort()
    await t.tick(100)
    expect(t.outcome.error?.code).toBe('aborted')
    expect(t.outcome.error?.afterSend).toBe(false)
    expect(t.channel.accepted).toHaveLength(0)
  })

  it('is cancelled at once when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const t = start(QUESTION, { signal: controller.signal })
    await flushPromises()
    expect(t.outcome.error?.code).toBe('aborted')
    expect(t.channel.sockets).toHaveLength(0)
  })

  it('stops every timer when it is done', async () => {
    const t = start(QUESTION, {}, channel => answerWith(channel, 'ok'))
    await t.tick(10)
    expect(t.outcome.settled).toBe(true)
    expect(t.clock.pendingTimers).toBe(0)
    expect(t.channel.sockets[0]?.closed).toBe(true)
  })
})

describe('ask: two questions do not mix', () => {
  it('takes the answer whose parent is our question and ignores one that echoes another question', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        // The answer to a question that somebody typed in the official chat at the same time.
        channel.answer(socket, { text: '别人的回答', parentId: 'other-event', echo: '别的问题' })
        channel.answer(socket, { text: '我的回答', parentId: question.id, echo: question.text, complete: true })
      }
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('我的回答')
  })

  it('ignores a `complete` of another turn', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        socket.push('output:gen-ai:chat:complete', {
          message: { role: 'assistant', content: '别人的' },
          'gen-ai:chat': { input: { type: 'input:text', data: { text: '别的问题' } } },
          toolCalls: [],
          usage: {},
        })
        channel.answer(socket, { text: '我的', parentId: question.id, echo: question.text, complete: true })
      }
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('我的')
  })

  it('does not take a message before its own question is out', async () => {
    // The server never answers the login, so no question is sent.
    const t = start(QUESTION, {}, (channel) => {
      channel.authMode = 'silent'
    })
    await t.tick(10)
    t.channel.sockets[0]?.push('output:gen-ai:chat:message', { message: { role: 'assistant', content: '早到的' } })
    await t.tick(10)
    expect(t.outcome.settled).toBe(false)
    expect(t.updates).toEqual([])
  })

  it('ignores a message of the user role', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        channel.answer(socket, { text: '我自己的话', role: 'user', parentId: question.id })
        channel.answer(socket, { text: '真回答', parentId: question.id, complete: true })
      }
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('真回答')
  })
})

describe('ask: the answers of the stage', () => {
  it('takes an answer by the input that the stage echoes, with no parent id (what the stage does)', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => channel.answer(socket, { text: '回声配对', echo: question.text, complete: true })
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('回声配对')
  })

  it('ignores the answer of a turn that somebody typed in the chat of AIRI (no input, no parent id)', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        // The turn typed in the official chat comes first. It carries no input of the channel.
        channel.answer(socket, { text: '官方窗口里那一轮', complete: true })
        channel.answer(socket, { text: '我的回答', echo: question.text, complete: true })
      }
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('我的回答')
    expect(t.updates).toEqual(['我的回答'])
  })

  it('compares the echoed text without the spaces around it', async () => {
    const t = start('  你好  ', {}, (channel) => {
      channel.onAccepted = (socket, question) => channel.answer(socket, { text: 'ok', echo: question.text.trim(), complete: true })
    })
    await t.tick(10)
    expect(t.outcome.result?.text).toBe('ok')
  })

  it('ends with what it has when the 90 s are over after a message, and does not call it "no answer"', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        channel.clock.setTimeout(() => channel.answer(socket, { text: '迟到的一段', echo: question.text }), 85_000)
      }
    })
    await t.tick(85_100)
    expect(t.outcome.settled).toBe(false)
    expect(t.updates).toEqual(['迟到的一段'])
    await t.tick(5000)
    expect(t.outcome.result).toEqual({ text: '迟到的一段', parts: 1, confirmed: false })
  })

  it('waits for `complete` after a pause between two messages of one turn (a tool call)', async () => {
    const t = start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        channel.answer(socket, { text: '我去查一下。', echo: question.text })
        channel.clock.setTimeout(() => channel.answer(socket, { text: '查到了：晴。', echo: question.text, complete: true }), 6000)
      }
    })
    await t.tick(7000)
    expect(t.outcome.result).toEqual({ text: '我去查一下。\n\n查到了：晴。', parts: 2, confirmed: true })
  })
})

describe('ask: a mark that the model wrote wrong', () => {
  const HEAD = '<|ACT {"emotion":"neutral"}'
  const REPLY = '纸船顺着小溪漂走了。'
  const REASONING = '虚构的思考内容'

  /** The message as the official app stores it when the mark took the whole reply. */
  const broken = (speech: string): Record<string, unknown> => ({ role: 'assistant', content: '', categorization: { speech, reasoning: REASONING } })

  function send(events: Array<'message' | 'complete'>, speech: string): Harness {
    return start(QUESTION, {}, (channel) => {
      channel.onAccepted = (socket, question) => {
        for (const event of events)
          socket.push(`output:gen-ai:chat:${event}`, { message: broken(speech) }, question.id)
      }
    })
  }

  it.each(['|>', '>', '|', ''])('shows the reply once after a mark that ends with "%s"', async (close) => {
    const t = send(['message', 'complete'], `${HEAD}${close}${REPLY}`)
    await t.tick(10)
    expect(t.outcome.result).toEqual({ text: REPLY, parts: 1, confirmed: true })
    expect(t.updates).toEqual([REPLY])
  })

  it.each(['|>', '>', '|', ''])('reads it from `complete` alone, with the mark ending "%s"', async (close) => {
    const t = send(['complete'], `${HEAD}${close}${REPLY}`)
    await t.tick(10)
    expect(t.outcome.result?.text).toBe(REPLY)
    expect(t.updates).toEqual([REPLY])
  })

  it('says at once that a finished turn has no content, and shows no reasoning', async () => {
    const t = send(['message', 'complete'], '')
    await t.tick(10)
    expect(t.outcome.error?.code).toBe('empty-answer')
    expect(t.outcome.error?.afterSend).toBe(true)
    expect(t.updates).toEqual([])
    expect(t.logs.join('\n')).not.toContain(REASONING)
    expect(t.channel.uplinksOfType('input:text')).toHaveLength(1)
  })
})

describe('ask: what must not leak', () => {
  it('has no token and no question text in the logs, in the error texts, and in the phases', async () => {
    const outcomes: Harness[] = []
    outcomes.push(start(QUESTION, {}, channel => answerWith(channel, '答案正文')))
    outcomes.push(start(QUESTION, {}, (channel) => {
      channel.mode = 'hang'
    }))
    outcomes.push(start(QUESTION, {}, (channel) => {
      channel.consumers = false
    }))
    outcomes.push(start(QUESTION))
    for (const t of outcomes)
      await t.tick(120_000)
    for (const t of outcomes) {
      const text = [...t.logs, t.outcome.error?.message ?? '', ...t.phases].join('\n')
      expect(text).not.toContain(TOKEN)
      expect(text).not.toContain(QUESTION)
      expect(text).not.toContain('答案正文')
    }
  })

  it('drops a frame that is not text, or that cannot be read, without an error', async () => {
    const t = start()
    await t.tick(10)
    const socket = t.channel.sockets[0]
    socket?.pushRaw(new ArrayBuffer(8))
    socket?.pushRaw('not json')
    socket?.pushRaw('{"json":{"no":"type"}}')
    await t.tick(10)
    expect(t.outcome.settled).toBe(false)
  })

  it('drops a frame that is too large and says it after the send', async () => {
    const t = start()
    await t.tick(10)
    t.channel.sockets[0]?.pushRaw('x'.repeat(ASK_LIMITS.maxFrameChars + 1))
    await t.tick(10)
    expect(t.outcome.error?.code).toBe('frame-too-large')
    expect(t.outcome.error?.afterSend).toBe(true)
  })
})

describe('decodeFrame', () => {
  it('reads the wrapped and the plain form, and the parent id', () => {
    const wrapped = JSON.stringify({ json: { type: 'x', data: { a: 1 }, metadata: { event: { id: '1', parentId: 'p' } } } })
    expect(decodeFrame(wrapped)).toEqual({ type: 'x', data: { a: 1 }, parentId: 'p' })
    expect(decodeFrame(JSON.stringify({ type: 'y' }))).toEqual({ type: 'y', data: undefined, parentId: undefined })
    expect(decodeFrame('nope')).toBeUndefined()
    expect(decodeFrame('[]')).toBeUndefined()
  })
})

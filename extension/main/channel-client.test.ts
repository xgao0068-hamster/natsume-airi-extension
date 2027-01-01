import type { AssistantMessage } from './channel-client'

import { describe, expect, it } from 'vitest'

import { LIMITS } from '../shared'
import { ALLOWED_UPLINK, assistantText, createChannelClient, decodeFrame, truncateText } from './channel-client'
import { createGuard } from './guard'
import { FakeClock, FakeSocket, flush, MemoryLogger } from './test-support'

const TOKEN = 'TOKEN-MARKER-9f3a61'

function setup(options: { config?: () => string, port?: number } = {}) {
  const clock = new FakeClock()
  const logger = new MemoryLogger()
  const sockets: FakeSocket[] = []
  const messages: AssistantMessage[] = []
  const counts = { toolCalls: 0, disconnects: 0 }
  const states: string[] = []
  let configText = options.config ?? (() => JSON.stringify({ hostname: '127.0.0.1', authToken: TOKEN, tlsConfig: null }))
  let reads = 0
  const client = createChannelClient({
    readConfigText: async () => {
      reads += 1
      return configText()
    },
    createSocket: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
    clock,
    logger,
    guard: createGuard({ clock, logger }),
    onAssistantMessage: message => messages.push(message),
    onToolCall: () => {
      counts.toolCalls += 1
    },
    onDisconnected: (cause) => {
      counts.disconnects += 1
      states.push(cause)
    },
    onReady: () => states.push('ready'),
    port: options.port,
    extensionVersion: '0.1.0',
    makeId: (() => {
      let count = 0
      return () => `id-${count++}`
    })(),
  })
  const last = () => sockets[sockets.length - 1] as FakeSocket
  /** Runs the handshake on the newest socket until the client is ready. */
  async function handshake(): Promise<FakeSocket> {
    await flush()
    const socket = last()
    socket.open()
    socket.receive({ type: 'module:authenticated', data: { authenticated: true } })
    const announce = socket.uplink[1]
    socket.receive({ type: 'extension:module:announced', data: { name: 'natsume', identity: (announce?.data as { identity: unknown }).identity } })
    return socket
  }
  return {
    clock,
    logger,
    sockets,
    messages,
    counts,
    states,
    client,
    last,
    handshake,
    setConfig: (next: () => string) => {
      configText = next
    },
    get reads() {
      return reads
    },
  }
}

describe('channel client: the handshake', () => {
  it('tells the self-check that it is ready, and why it is not', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receive({ type: 'error', data: {} })
    expect(t.states).toEqual(['ready'])
    t.setConfig(() => 'not json')
    socket.onclose?.({})
    t.clock.advance(500)
    await flush()
    expect(t.states).toEqual(['ready', 'closed', 'config-unreadable:SyntaxError'])
  })

  it('connects to 127.0.0.1:6121, authenticates, announces, and is ready', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    expect(socket.url).toBe('ws://127.0.0.1:6121/ws')
    expect(socket.uplink.map(event => event.type)).toEqual(['module:authenticate', 'extension:module:announce'])
    expect(socket.uplink[0]?.data).toEqual({ token: TOKEN })
    expect(socket.uplink[1]?.data).toMatchObject({ name: 'natsume', possibleEvents: [], dependencies: [] })
    expect(socket.uplink[0]?.metadata).toMatchObject({ source: { kind: 'plugin', plugin: { id: 'natsume' } } })
    expect(t.client.state).toBe('ready')
  })

  it('uses the port that the host gives', async () => {
    const t = setup({ port: 7000 })
    t.client.start()
    await flush()
    expect(t.last().url).toBe('ws://127.0.0.1:7000/ws')
  })

  it('does not announce before the server says it knows the token', async () => {
    const t = setup()
    t.client.start()
    await flush()
    t.last().open()
    expect(t.last().uplink.map(event => event.type)).toEqual(['module:authenticate'])
    expect(t.client.state).toBe('authenticating')
  })

  it('is ready only for its own announcement, or a registry list that has it', async () => {
    const t = setup()
    t.client.start()
    await flush()
    const socket = t.last()
    socket.open()
    socket.receive({ type: 'module:authenticated', data: { authenticated: true } })
    socket.receive({ type: 'extension:module:announced', data: { name: 'natsume', identity: { id: 'someone-else' } } })
    socket.receive({ type: 'extension:module:announced', data: { name: 'other', identity: { id: 'id-0' } } })
    expect(t.client.state).toBe('announcing')
    const mine = (socket.uplink[1]?.data as { identity: { id: string } }).identity
    socket.receive({ type: 'registry:modules:sync', data: { modules: [{ name: 'other', identity: { id: 'x' } }, { name: 'natsume', identity: mine }] } })
    expect(t.client.state).toBe('ready')
  })

  it('reads the frames of the server in both forms, wrapped and plain', () => {
    expect(decodeFrame(JSON.stringify({ json: { type: 'a', data: { x: 1 } }, meta: { values: {} } }))).toEqual({ type: 'a', data: { x: 1 } })
    expect(decodeFrame(JSON.stringify({ type: 'a', data: { x: 1 } }))).toEqual({ type: 'a', data: { x: 1 } })
    expect(decodeFrame('not json')).toBeUndefined()
    expect(decodeFrame(JSON.stringify({ json: { data: {} } }))).toBeUndefined()
  })
})

describe('channel client: what it reads', () => {
  it('reports a tool call without reading it, and only when it is ready', async () => {
    const t = setup()
    t.client.start()
    await flush()
    t.last().open()
    t.last().receive({ type: 'output:gen-ai:chat:tool-call', data: {} })
    expect(t.counts.toolCalls).toBe(0)
    const socket = await t.handshake()
    socket.receive({ type: 'output:gen-ai:chat:tool-call', data: { toolCall: { toolName: 'x', args: 'y' } } })
    expect(t.counts.toolCalls).toBe(1)
    expect(t.logger.text).not.toContain('toolName')
  })

  it('skips a message of another role, and reads one without a role', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { role: 'user', content: 'mine' } } })
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { content: 'plain' } } })
    expect(t.messages.map(message => message.text)).toEqual(['plain'])
  })

  it('does not read the complete event', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receive({ type: 'output:gen-ai:chat:complete', data: { message: { role: 'assistant', content: 'again' } } })
    expect(t.messages).toEqual([])
  })

  it('tells that the connection is gone, and not after stop', async () => {
    const t = setup()
    t.client.start()
    const first = await t.handshake()
    first.drop()
    expect(t.counts.disconnects).toBe(1)
    t.client.stop()
    expect(t.counts.disconnects).toBe(1)
  })
})

describe('channel client: what goes up', () => {
  it('sends only the authentication, the announcement, and the answer to a heartbeat', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { role: 'assistant', content: 'hello' } } })
    socket.receive({ type: 'output:gen-ai:chat:complete', data: {} })
    socket.receive({ type: 'spark:command', data: { intent: 'x' } })
    socket.receive({ type: 'registry:modules:sync', data: { modules: [] } })
    socket.receive({ type: 'transport:connection:heartbeat', data: { kind: 'ping', message: 'x', at: 1 } })
    socket.receive({ type: 'context:update', data: {} })
    const types = socket.uplink.map(event => event.type)
    expect(types).toEqual(['module:authenticate', 'extension:module:announce', 'transport:connection:heartbeat'])
    expect(types.every(type => (ALLOWED_UPLINK as readonly string[]).includes(type))).toBe(true)
    expect(types).not.toContain('context:update')
    expect(socket.uplink[2]?.data).toMatchObject({ kind: 'pong' })
    expect(socket.sent.join('')).not.toContain('hello')
  })

  it('does not answer a pong or an unknown heartbeat', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receive({ type: 'transport:connection:heartbeat', data: { kind: 'pong' } })
    socket.receive({ type: 'transport:connection:heartbeat', data: {} })
    expect(socket.uplink).toHaveLength(2)
  })
})

describe('channel client: the token', () => {
  it('goes into the one authenticate message and into no log line', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receive({ type: 'error', data: { message: `bad token ${TOKEN}` } })
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { content: `say ${TOKEN}` } } })
    socket.drop()
    t.clock.advance(500)
    await flush()
    t.last().open()
    t.last().receive({ type: 'module:authenticated', data: { authenticated: false } })
    t.client.stop()
    expect(t.logger.text).not.toContain(TOKEN)
    expect(t.logger.lines.length).toBeGreaterThan(0)
    const withToken = t.sockets.flatMap(socketItem => socketItem.sent).filter(text => text.includes(TOKEN))
    expect(withToken).toHaveLength(2)
    for (const socketItem of t.sockets)
      expect(socketItem.uplink.filter(event => JSON.stringify(event).includes(TOKEN)).map(event => event.type)).toEqual(['module:authenticate'])
  })

  it('is read again for each connection, so a new token is taken', async () => {
    const t = setup()
    t.client.start()
    const first = await t.handshake()
    first.drop()
    t.setConfig(() => JSON.stringify({ hostname: '127.0.0.1', authToken: 'NEW-TOKEN-1' }))
    t.clock.advance(500)
    await flush()
    t.last().open()
    expect(t.last().uplink[0]?.data).toEqual({ token: 'NEW-TOKEN-1' })
    expect(t.reads).toBe(2)
  })

  it('does not connect without a token, and says why without printing the file', async () => {
    const t = setup({ config: () => JSON.stringify({ hostname: '127.0.0.1', authToken: '  ' }) })
    t.client.start()
    await flush()
    expect(t.sockets).toHaveLength(0)
    expect(t.logger.text).toContain('channel-disconnected cause=config-invalid')
  })

  it('does not connect with a config that is not JSON, and does not log the file', async () => {
    const t = setup({ config: () => `{ authToken: ${TOKEN}` })
    t.client.start()
    await flush()
    expect(t.sockets).toHaveLength(0)
    expect(t.logger.text).toContain('config-unreadable:SyntaxError')
    expect(t.logger.text).not.toContain(TOKEN)
  })

  it('does not connect over TLS, which the client does not support', async () => {
    const t = setup({ config: () => JSON.stringify({ authToken: TOKEN, tlsConfig: { cert: 'c' } }) })
    t.client.start()
    await flush()
    expect(t.sockets).toHaveLength(0)
    expect(t.logger.text).toContain('cause=tls-not-supported')
  })

  it('connects later when the config gets a token', async () => {
    let text = JSON.stringify({ authToken: '' })
    const t = setup({ config: () => text })
    t.client.start()
    await flush()
    expect(t.sockets).toHaveLength(0)
    text = JSON.stringify({ authToken: TOKEN })
    t.clock.advance(500)
    await flush()
    expect(t.sockets).toHaveLength(1)
  })
})

describe('channel client: reconnect', () => {
  it('connects again with a growing wait, and starts over after a good connection', async () => {
    const t = setup()
    t.client.start()
    const first = await t.handshake()
    first.drop()
    expect(t.client.state).toBe('waiting')
    t.clock.advance(499)
    await flush()
    expect(t.sockets).toHaveLength(1)
    t.clock.advance(1)
    await flush()
    expect(t.sockets).toHaveLength(2)
    // The second socket never opens: 3 seconds to connect, then 1.5 seconds of wait.
    t.clock.advance(3000)
    expect(t.client.state).toBe('waiting')
    expect(t.sockets[1]?.closed).toBe(true)
    t.clock.advance(1499)
    await flush()
    expect(t.sockets).toHaveLength(2)
    t.clock.advance(1)
    await flush()
    expect(t.sockets).toHaveLength(3)
    await t.handshake()
    expect(t.client.state).toBe('ready')
    t.last().drop()
    t.clock.advance(500)
    await flush()
    expect(t.sockets).toHaveLength(4)
  })

  it('never gives up, and waits 30 seconds at most', async () => {
    const t = setup()
    t.client.start()
    await flush()
    for (let index = 0; index < 12; index += 1) {
      t.clock.advance(3000)
      t.clock.advance(30_000)
      await flush()
    }
    expect(t.sockets.length).toBeGreaterThan(8)
    expect(t.client.state).not.toBe('stopped')
  })

  it('tries again when the server does not know the token', async () => {
    const t = setup()
    t.client.start()
    await flush()
    t.last().open()
    t.last().receive({ type: 'module:authenticated', data: { authenticated: false } })
    expect(t.client.state).toBe('waiting')
    expect(t.logger.text).toContain('cause=auth-rejected')
  })

  it('tries again when the server sends an error during the handshake', async () => {
    const t = setup()
    t.client.start()
    await flush()
    t.last().open()
    t.last().receive({ type: 'error', data: { message: 'x' } })
    expect(t.client.state).toBe('waiting')
  })

  it('gives the server 5 seconds to answer the token, and 5 more to answer the announcement', async () => {
    const t = setup()
    t.client.start()
    await flush()
    t.last().open()
    t.clock.advance(4999)
    expect(t.client.state).toBe('authenticating')
    t.clock.advance(1)
    expect(t.client.state).toBe('waiting')
    t.clock.advance(500)
    await flush()
    t.last().open()
    t.last().receive({ type: 'module:authenticated', data: { authenticated: true } })
    t.clock.advance(4999)
    expect(t.client.state).toBe('announcing')
    t.clock.advance(1)
    expect(t.client.state).toBe('waiting')
  })

  it('stops for good: the socket is closed and no timer is left', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    t.client.stop()
    expect(socket.closed).toBe(true)
    expect(t.clock.pending).toBe(0)
    expect(t.client.state).toBe('stopped')
    socket.drop()
    t.clock.advance(60_000)
    await flush()
    expect(t.sockets).toHaveLength(1)
  })

  it('stops also while it waits to connect again', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.drop()
    t.client.stop()
    t.clock.advance(60_000)
    await flush()
    expect(t.sockets).toHaveLength(1)
  })
})

describe('channel client: what comes down', () => {
  it('passes the text of an assistant message, cut to 2000 characters', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { role: 'assistant', content: 'short' } } })
    socket.receive({ type: 'output:gen-ai:chat:message', data: { message: { role: 'assistant', content: 'a'.repeat(5000) } } })
    expect(t.messages.map(message => message.text.length)).toEqual([5, LIMITS.textChars])
  })

  it('reads the text parts of a message that has parts, and nothing else', () => {
    const data = {
      message: {
        content: [
          { type: 'text', text: 'one ' },
          { type: 'image_url', image_url: { url: 'airi-asset:abc' } },
          { type: 'text', text: 'two' },
        ],
      },
    }
    expect(assistantText(data)).toBe('one two')
    expect(assistantText({ message: { content: [{ type: 'image_url' }] } })).toBeUndefined()
    expect(assistantText({ message: { content: '' } })).toBeUndefined()
    expect(assistantText({ message: {} })).toBeUndefined()
    expect(assistantText(null)).toBeUndefined()
  })

  it('reads the speech when a wrong mark left the content empty', () => {
    const message = { role: 'assistant', content: '', categorization: { speech: '<|ACT {"emotion":"neutral"}>纸船漂走了。', reasoning: '虚构的思考' } }
    expect(assistantText({ message })).toBe('纸船漂走了。')
    expect(assistantText({ message: { ...message, categorization: { reasoning: '虚构的思考' } } })).toBeUndefined()
  })

  it('does not cut a character in two', () => {
    const text = `${'a'.repeat(1999)}\u{1F600}tail`
    const cut = truncateText(text, 2000)
    expect(cut).toBe('a'.repeat(1999))
    expect(truncateText('short', 2000)).toBe('short')
  })

  it('ignores a message before it is ready', async () => {
    const t = setup()
    t.client.start()
    await flush()
    t.last().open()
    t.last().receive({ type: 'output:gen-ai:chat:message', data: { message: { content: 'early' } } })
    expect(t.messages).toEqual([])
  })

  it('drops a frame over the size limit before it parses it', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    const huge = `{"json":{"type":"output:gen-ai:chat:message","data":{"message":{"content":"${'a'.repeat(LIMITS.channelFrameBytes)}"}}}}`
    socket.receiveText(huge)
    socket.receiveText(Buffer.from('{}'))
    expect(t.messages).toEqual([])
    expect(t.logger.text).toContain('channel-frame-dropped reason=too-large')
    expect(t.logger.text).toContain('channel-frame-dropped reason=not-text')
  })

  it('ignores a frame that is not an event, and an event it does not use', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.receiveText('not json')
    socket.receiveText('{"json":{"no":"type"}}')
    socket.receive({ type: 'input:text', data: { text: 'x' } })
    expect(t.messages).toEqual([])
    expect(t.client.state).toBe('ready')
  })
})

describe('channel client: the heartbeat', () => {
  const pong = { type: 'transport:connection:heartbeat', data: { kind: 'pong', message: 'x', at: 1 } }
  const kindsOf = (socket: FakeSocket) => socket.uplink.filter(event => event.type === 'transport:connection:heartbeat').map(event => event.data.kind)

  it('pings every 15 seconds while it is ready', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    t.clock.advance(14_999)
    expect(kindsOf(socket)).toEqual([])
    t.clock.advance(1)
    expect(kindsOf(socket)).toEqual(['ping'])
    socket.receive(pong)
    t.clock.advance(15_000)
    expect(kindsOf(socket)).toEqual(['ping', 'ping'])
  })

  it('does not ping before it is ready', async () => {
    const t = setup()
    t.client.start()
    await flush()
    t.last().open()
    t.clock.advance(4000)
    expect(kindsOf(t.last())).toEqual([])
  })

  it('stays connected for as long as the server answers', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    for (let round = 0; round < 20; round += 1) {
      t.clock.advance(15_000)
      socket.receive(pong)
    }
    expect(t.client.state).toBe('ready')
    expect(kindsOf(socket)).toHaveLength(20)
  })

  it('connects again when the server sends nothing for 45 seconds', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    t.clock.advance(44_999)
    expect(t.client.state).toBe('ready')
    t.clock.advance(1)
    expect(t.client.state).toBe('waiting')
    expect(socket.closed).toBe(true)
    expect(t.logger.text).toContain('cause=heartbeat-timeout')
    t.clock.advance(500)
    await flush()
    expect(t.sockets).toHaveLength(2)
  })

  it('counts any frame of the server as a sign of life', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    t.clock.advance(40_000)
    socket.receive({ type: 'registry:modules:health:healthy', data: {} })
    t.clock.advance(40_000)
    expect(t.client.state).toBe('ready')
  })

  it('stops pinging when the connection is gone', async () => {
    const t = setup()
    t.client.start()
    const socket = await t.handshake()
    socket.drop()
    // Only the timer of the next try is left.
    expect(t.clock.pending).toBe(1)
    t.clock.advance(499)
    expect(kindsOf(socket)).toEqual([])
  })
})


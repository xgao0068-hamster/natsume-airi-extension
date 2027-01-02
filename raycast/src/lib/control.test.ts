import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { AIRI_CHAT_STATES, controlChannel } from '../../../extension/shared'
import { RAYCAST_COMMANDS } from '../../../extension/shared/usage'
import {
  AIRI_STATES,
  DEFAULT_SCALE,
  MAX_LINE_BYTES,
  MAX_SAY_CHARS,
  SIZE_STEPS,
  airiStateCommand,
  checkReply,
  currentSize,
  encodeLine,
  hideCommand,
  homeCommand,
  nextScale,
  openChatCommand,
  openSettingsCommand,
  queryAiriState,
  quietCommand,
  sayCommand,
  sendControl,
  showCommand,
  silentReason,
  sizeCommand,
  sizeStateCommand,
  usedCommand,
  WAKE_SOCKET_FILE,
  withWake,
} from './control'
import { unixSocketTransport } from './control-net'
import { ControlError } from './errors'

function codeOf(run: () => unknown): string | undefined {
  try {
    run()
  }
  catch (error) {
    return (error as ControlError).code
  }
  return undefined
}

describe('the commands match the schema of the extension', () => {
  const commands = [
    showCommand(),
    hideCommand(),
    homeCommand(),
    quietCommand(true),
    quietCommand(false),
    sayCommand('你好，我是测试。'),
    sayCommand('x'.repeat(MAX_SAY_CHARS)),
    sayCommand('字'.repeat(MAX_SAY_CHARS)),
    ...SIZE_STEPS.map(step => sizeCommand(step)),
    airiStateCommand(),
    sizeStateCommand(),
    openChatCommand(),
    openSettingsCommand(),
    ...RAYCAST_COMMANDS.map(name => usedCommand(name)),
  ]

  it.each(commands.map(command => [command.type, command] as const))('the %s line is accepted by the channel of the extension', (_type, command) => {
    const line = encodeLine(command)
    expect(line.endsWith('\n')).toBe(true)
    expect(line.indexOf('\n')).toBe(line.length - 1)
    const parsed = controlChannel.parse(line.trim())
    expect(parsed.ok).toBe(true)
    if (parsed.ok)
      expect(parsed.value).toEqual(command)
  })

  it('has the version 1 in every command and no other field than the schema has', () => {
    expect(encodeLine(showCommand())).toBe('{"v":1,"type":"show"}\n')
    expect(encodeLine(quietCommand(true))).toBe('{"v":1,"type":"quiet","on":true}\n')
    expect(encodeLine(sizeCommand(1.25))).toBe('{"v":1,"type":"size","scale":1.25}\n')
    expect(encodeLine(sayCommand('嗨'))).toBe('{"v":1,"type":"say","text":"嗨"}\n')
  })

  it('stays inside the line limit of the socket for the longest text', () => {
    // The worst case of the escapes: a control character takes six bytes.
    const worst = sayCommand('\u0001'.repeat(MAX_SAY_CHARS))
    expect(new TextEncoder().encode(encodeLine(worst)).byteLength).toBeLessThanOrEqual(MAX_LINE_BYTES)
  })
})

describe('the lines are the same as the lines of the Hammerspoon encoder', () => {
  interface LineCase {
    label: string
    command: { type: string, scale?: number, text?: string, on?: boolean, reason?: string }
    line: string
  }

  it('gives the bytes of the shared fixture for every command that it can make', async () => {
    const here = dirname(fileURLToPath(import.meta.url))
    const text = await readFile(join(here, '..', '..', '..', 'extension', 'legacy-fixtures', 'test', 'fixtures', 'control-lines.json'), 'utf8')
    const { lines } = JSON.parse(text) as { lines: LineCase[] }
    const checked: string[] = []
    for (const entry of lines) {
      const { command } = entry
      let made
      if (command.type === 'show')
        made = showCommand()
      else if (command.type === 'hide')
        made = hideCommand()
      else if (command.type === 'home')
        made = homeCommand()
      else if (command.type === 'size' && command.scale !== undefined && command.scale >= 0.1 && command.scale <= 4)
        made = sizeCommand(command.scale)
      else if (command.type === 'say' && command.text !== undefined)
        made = sayCommand(command.text)
      else if (command.type === 'quiet' && command.on !== undefined && command.reason === undefined)
        made = quietCommand(command.on)
      // The other cases are the ones that the thin shell cuts or drops. This encoder refuses them or does not make them.
      if (made === undefined)
        continue
      expect(encodeLine(made), entry.label).toBe(`${entry.line}\n`)
      checked.push(entry.label)
    }
    // The fixture must not shrink without anyone noticing.
    expect(checked.length).toBeGreaterThanOrEqual(8)
  })
})

describe('the commands refuse bad input before anything is written', () => {
  it('refuses an empty or too long text, and a scale out of range', () => {
    expect(codeOf(() => sayCommand(''))).toBe('bad-input')
    expect(codeOf(() => sayCommand('   '))).toBe('bad-input')
    expect(codeOf(() => sayCommand('x'.repeat(MAX_SAY_CHARS + 1)))).toBe('bad-input')
    expect(codeOf(() => sizeCommand(0))).toBe('bad-input')
    expect(codeOf(() => sizeCommand(4.5))).toBe('bad-input')
    expect(codeOf(() => sizeCommand(Number.NaN))).toBe('bad-input')
  })
})

describe('the steps of bigger and smaller', () => {
  it('moves one step and stops at the ends', () => {
    expect(DEFAULT_SCALE).toBe(1)
    expect(nextScale(1, 'bigger')).toBe(1.25)
    expect(nextScale(1, 'smaller')).toBe(0.8)
    expect(nextScale(1.25, 'bigger')).toBe(1.5)
    expect(nextScale(2, 'bigger')).toBeUndefined()
    expect(nextScale(0.6, 'smaller')).toBeUndefined()
  })

  it('finds the next step from a scale that is between two steps', () => {
    expect(nextScale(1.1, 'bigger')).toBe(1.25)
    expect(nextScale(1.1, 'smaller')).toBe(1)
    expect(nextScale(3, 'bigger')).toBeUndefined()
    expect(nextScale(0.2, 'smaller')).toBeUndefined()
  })
})

describe('the answer of the socket', () => {
  it('takes ok:true', () => {
    expect(() => checkReply('{"v":1,"ok":true}')).not.toThrow()
  })

  it('turns ok:false into an error with the reason', () => {
    try {
      checkReply('{"v":1,"ok":false,"reason":"invalid"}')
      expect.unreachable()
    }
    catch (error) {
      expect((error as ControlError).code).toBe('rejected')
      expect((error as ControlError).message).toBe('invalid')
    }
  })

  it('refuses an answer that is not JSON or has no ok', () => {
    expect(codeOf(() => checkReply('hello'))).toBe('bad-reply')
    expect(codeOf(() => checkReply('{"v":1}'))).toBe('bad-reply')
    expect(codeOf(() => checkReply('null'))).toBe('bad-reply')
  })

  it('writes the line and checks the answer', async () => {
    const written: string[] = []
    await sendControl(showCommand(), async (line) => {
      written.push(line)
      return '{"v":1,"ok":true}'
    })
    expect(written).toEqual(['{"v":1,"type":"show"}\n'])
    await expect(sendControl(hideCommand(), async () => '{"v":1,"ok":false,"reason":"bad-json"}')).rejects.toMatchObject({ code: 'rejected' })
    await expect(sendControl(hideCommand(), async () => {
      throw new ControlError('not-running')
    })).rejects.toMatchObject({ code: 'not-running' })
  })
})

describe('the transport on a real Unix socket', () => {
  let folder: string | undefined
  afterEach(async () => {
    if (folder)
      await rm(folder, { recursive: true, force: true })
    folder = undefined
  })

  it('writes one line and reads one line', async () => {
    folder = await mkdtemp(join(tmpdir(), 'natsume-sock-'))
    const path = join(folder, 'n.sock')
    const received: string[] = []
    const server = createServer((connection) => {
      connection.setEncoding('utf8')
      connection.on('data', (chunk: string) => {
        received.push(chunk)
        connection.write('{"v":1,"ok":true}\n')
      })
    })
    await new Promise<void>(resolve => server.listen(path, resolve))
    try {
      await sendControl(sayCommand('嗨'), unixSocketTransport(path, 1000))
      expect(received).toEqual(['{"v":1,"type":"say","text":"嗨"}\n'])
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('says that she is not running when there is no socket', async () => {
    folder = await mkdtemp(join(tmpdir(), 'natsume-sock-'))
    await expect(sendControl(showCommand(), unixSocketTransport(join(folder, 'missing.sock'), 500))).rejects.toMatchObject({ code: 'not-running' })
  })

  it('says that she does not answer when the socket stays silent', async () => {
    folder = await mkdtemp(join(tmpdir(), 'natsume-sock-'))
    const path = join(folder, 'n.sock')
    const open: Array<{ destroy: () => void }> = []
    const server = createServer(connection => open.push(connection))
    await new Promise<void>(resolve => server.listen(path, resolve))
    try {
      await expect(sendControl(showCommand(), unixSocketTransport(path, 100))).rejects.toMatchObject({ code: 'no-reply' })
    }
    finally {
      for (const connection of open)
        connection.destroy()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

describe('a line that is not shown', () => {
  it('knows hidden and quiet, and nothing else', () => {
    for (const reason of ['hidden', 'quiet'])
      expect(silentReason(new ControlError('rejected', reason))).toBe(reason)
    expect(silentReason(new ControlError('rejected', 'not-ready'))).toBeUndefined()
    expect(silentReason(new ControlError('no-reply', 'quiet'))).toBeUndefined()
    expect(silentReason(new Error('hidden'))).toBeUndefined()
  })
})

describe('the question for the state of the official chat', () => {
  it('reads the word of the answer', async () => {
    const lines: string[] = []
    const state = await queryAiriState(async (line) => {
      lines.push(line)
      return '{"v":1,"ok":true,"state":"no-model"}'
    })
    expect(state).toBe('no-model')
    expect(lines).toEqual(['{"v":1,"type":"airi-state"}\n'])
  })

  it('has the same words as the extension', () => {
    expect([...AIRI_STATES]).toEqual([...AIRI_CHAT_STATES])
  })

  it('is unknown with an older extension, a strange answer, or no socket', async () => {
    for (const reply of ['{"v":1,"ok":false,"reason":"invalid"}', '{"v":1,"ok":true}', '{"v":1,"ok":true,"state":"other"}', 'nonsense'])
      expect(await queryAiriState(async () => reply), reply).toBe('unknown')
    expect(await queryAiriState(async () => {
      throw new ControlError('not-running')
    })).toBe('unknown')
  })
})

describe('her size of now', () => {
  const answers = (scale: number) => async () => `{"v":1,"ok":true,"scale":${scale}}`

  it('is the start of the next step after a scroll, not the last size that was sent', async () => {
    const { scale } = await currentSize(answers(1.7), undefined)
    expect(nextScale(scale, 'bigger')).toBe(2)
  })

  it('is the one of the display that she is on after she was taken to another', async () => {
    const { scale } = await currentSize(answers(0.75), '1.5')
    expect(nextScale(scale, 'bigger')).toBe(0.8)
  })

  it('is the last size that was sent with an older extension that refuses the question', async () => {
    const refuses = async () => '{"v":1,"ok":false,"reason":"invalid"}'
    expect(await currentSize(refuses, '1.5')).toEqual({ scale: 1.5 })
    expect(await currentSize(refuses, undefined)).toEqual({ scale: DEFAULT_SCALE })
  })

  it('stops at the largest size that her display has room for, and does not send it again', async () => {
    const roomy = async () => '{"v":1,"ok":true,"scale":1.5,"max":1.673}'
    const { scale, max } = await currentSize(roomy, undefined)
    expect(nextScale(scale, 'bigger', max)).toBe(1.673)
    expect(nextScale(1.673, 'bigger', max)).toBeUndefined()
    expect(nextScale(1.673, 'smaller', max)).toBe(1.5)
  })
})

describe('the wake socket (PRO-1469)', () => {
  const ok = async () => '{"v":1,"ok":true}'
  const fails = (code: 'not-running' | 'no-reply') => async (): Promise<string> => {
    throw new ControlError(code)
  }

  it('is the one that the extension opens', async () => {
    const adapter = await readFile(join(dirname(fileURLToPath(import.meta.url)), '../../../extension/main/electron-adapter.ts'), 'utf8')
    expect(adapter).toContain(`join(support, '${WAKE_SOCKET_FILE}')`)
  })

  it('takes the line only when nothing answers on the control socket', async () => {
    await expect(sendControl(showCommand(), withWake(fails('not-running'), ok))).resolves.toBe('{"v":1,"ok":true}')
    await expect(sendControl(showCommand(), withWake(fails('no-reply'), ok))).rejects.toMatchObject({ code: 'no-reply' })
  })

  it('keeps the first error when both are gone', async () => {
    await expect(sendControl(showCommand(), withWake(fails('not-running'), fails('no-reply')))).rejects.toMatchObject({ code: 'not-running' })
  })
})

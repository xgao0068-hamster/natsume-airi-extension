import { describe, expect, it } from 'vitest'

import type { RigOptions } from '../test-support'

import { fakeOrca } from '../../shared/orca-test-support'
import { rig } from '../test-support'
import { ASK_JAPANESE, BOTS_MAX_SECONDS, BOTS_SECONDS, botsLine, DONE_JAPANESE, TITLE_CHARS } from './bots'

const BOT = 'example-bot@example-server'

type Orca = ReturnType<typeof fakeOrca>

/** Time passes, and what `orca` answers is taken in after each second. */
async function pass(r: ReturnType<typeof rig>, seconds: number): Promise<void> {
  for (let i = 0; i < seconds; i += 1) {
    r.pass(1)
    await new Promise(resolve => setImmediate(resolve))
  }
}

/** One read of each bot, and what she says of it. */
const round = (r: ReturnType<typeof rig>): Promise<void> => pass(r, BOTS_SECONDS + 12)

async function start(orca: Orca, options: RigOptions = {}, setting = BOT) {
  const r = rig({ items: ['bots'], config: { orcaBots: setting }, orca: orca.run, ...options })
  await pass(r, 12)
  return r
}

const logs = (r: ReturnType<typeof rig>) => r.of('desk.log')

describe('an empty setting', () => {
  it('starts no process and no timer of its own', async () => {
    const orca = fakeOrca()
    const r = rig({ items: ['bots'], orca: orca.run })
    await pass(r, BOTS_SECONDS * 3)
    expect(orca.calls).toEqual([])
    expect(r.said()).toEqual([])
    expect(r.time.pending).toBe(rig({ items: [] }).time.pending)
  })

  it('stops reading when the setting is emptied, and forgets what was read', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'one', 'needs_you')
    const r = await start(orca)
    expect(Object.keys(r.stored.bots ?? {})).toEqual([BOT])
    r.handle({ v: 1, type: 'desk.config', config: {} })
    const before = orca.calls.length
    await round(r)
    expect(orca.calls).toHaveLength(before)
    expect(r.stored.bots).toEqual({})
  })
})

describe('what she says', () => {
  it('only notes what is there at the first read', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'old-ask', 'needs_you')
    orca.put(BOT, 'old-done', 'done')
    const r = await start(orca)
    await round(r)
    expect(r.said()).toEqual([])
  })

  it('says a new item that needs you, once, with a fixed Japanese sentence', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    orca.put(BOT, 'one', 'needs_you', { title: 'pick a colour' })
    await round(r)
    await round(r)
    orca.touch(BOT, 'one')
    await round(r)
    expect(r.texts()).toEqual(['有事等你定：「pick a colour」。'])
    expect(r.said()[0]).toMatchObject({ kind: 'botAsk', japanese: ASK_JAPANESE })
  })

  it('says an item that was done, once, also when it changes after that', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'one', 'in_progress', { title: 'paint the wall' })
    const r = await start(orca)
    orca.put(BOT, 'one', 'done')
    await round(r)
    orca.touch(BOT, 'one')
    await round(r)
    expect(r.texts()).toEqual(['做完了一件：「paint the wall」。'])
    expect(r.said()[0]).toMatchObject({ kind: 'botDone', japanese: DONE_JAPANESE })
  })

  it('does not take a canceled item or one that is gone for a done one', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'one', 'in_progress')
    const r = await start(orca)
    orca.put(BOT, 'one', 'canceled')
    await round(r)
    expect(r.said()).toEqual([])
  })

  it('says an item again when it needs you again after your answer', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    orca.put(BOT, 'one', 'needs_you')
    await round(r)
    orca.put(BOT, 'one', 'in_progress')
    await round(r)
    orca.put(BOT, 'one', 'needs_you')
    await round(r)
    expect(r.said()).toHaveLength(2)
  })

  it('makes one line of several', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'c', 'in_progress')
    const r = await start(orca)
    orca.put(BOT, 'a', 'needs_you')
    orca.put(BOT, 'b', 'needs_you')
    orca.put(BOT, 'c', 'done')
    await round(r)
    expect(r.texts()).toEqual(['有 2 件事等你定，另外做完了 1 件。'])
    expect(r.said()[0]!.japanese).toBe(ASK_JAPANESE)
  })

  it('keeps a line while a meeting runs, and says all of it in one afterwards', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    r.main({ meeting: true })
    orca.put(BOT, 'a', 'needs_you')
    await round(r)
    orca.put(BOT, 'b', 'needs_you')
    await round(r)
    expect(r.said()).toEqual([])
    r.main()
    await round(r)
    await round(r)
    expect(r.texts()).toEqual(['有 2 件事等你定。'])
  })

  it.each(['dnd', 'hidden'] as const)('says nothing while %s, and says it later', async (flag) => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    r.main({ [flag]: true })
    orca.put(BOT, 'a', 'needs_you')
    await round(r)
    expect(r.said()).toEqual([])
    r.main()
    await round(r)
    expect(r.said()).toHaveLength(1)
  })

  it('drops a line that is not said yet when you answered in the meantime', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    r.main({ meeting: true })
    orca.put(BOT, 'a', 'needs_you')
    await round(r)
    orca.put(BOT, 'a', 'in_progress')
    await round(r)
    r.main()
    await round(r)
    expect(r.said()).toEqual([])
  })

  it('opens Orca at a click after the line', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    orca.put(BOT, 'a', 'needs_you')
    await round(r)
    r.click()
    expect(r.mac.opened).toEqual([['-a', 'Orca']])
  })

  it('cuts a long title', () => {
    const line = botsLine(1, 0, `${'长'.repeat(TITLE_CHARS + 20)}\nsecond`)
    expect(line).toBe(`有事等你定：「${'长'.repeat(TITLE_CHARS)}…」。`)
  })
})

describe('full screen and a quiet application', () => {
  const terminal = async (orca: Orca) => {
    const r = await start(orca, { items: ['bots', 'apps'] })
    r.sense({ kind: 'front', bundle: 'com.apple.Terminal' })
    return r
  }
  const leaveTerminal = (r: ReturnType<typeof rig>): void => r.sense({ kind: 'front', bundle: 'com.apple.finder' })

  it('says that an item needs you in full screen, as a bubble without sound, once', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    r.main({ fullscreen: true })
    orca.put(BOT, 'a', 'needs_you')
    await round(r)
    r.main()
    await round(r)
    expect(r.said()).toMatchObject([{ kind: 'botAsk', voiced: false, through: true }])
    expect(r.said()[0]!.japanese).toBeUndefined()
  })

  it('says what was done only after full screen, and soon after it, once', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'a', 'in_progress')
    const r = await start(orca)
    r.main({ fullscreen: true })
    orca.put(BOT, 'a', 'done')
    await round(r)
    await round(r)
    expect(r.said()).toEqual([])
    r.main()
    await pass(r, 15)
    await round(r)
    expect(r.said()).toMatchObject([{ kind: 'botDone' }])
  })

  it('says that an item needs you while a terminal is in front', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await terminal(orca)
    orca.put(BOT, 'a', 'needs_you')
    await round(r)
    expect(r.said()).toMatchObject([{ kind: 'botAsk' }])
  })

  it('says what was done when you leave the terminal, and logs one refusal for all the reads before', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'a', 'in_progress')
    const r = await terminal(orca)
    orca.put(BOT, 'a', 'done')
    await round(r)
    await round(r)
    await round(r)
    expect(r.said()).toEqual([])
    expect(logs(r).filter(entry => entry.kind === 'botDone').map(entry => entry.event)).toEqual(['hold'])
    leaveTerminal(r)
    await pass(r, 15)
    expect(r.said()).toMatchObject([{ kind: 'botDone' }])
  })

  it('counts again when the kept line is said', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'a', 'in_progress')
    orca.put(BOT, 'b', 'in_progress')
    const r = await terminal(orca)
    orca.put(BOT, 'a', 'done')
    await round(r)
    orca.put(BOT, 'b', 'done')
    await round(r)
    leaveTerminal(r)
    await pass(r, 15)
    await round(r)
    expect(r.texts()).toEqual(['做完了 2 件。'])
  })

  it('says at once that an item needs you, while what was done is still kept', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'a', 'in_progress')
    const r = await terminal(orca)
    orca.put(BOT, 'a', 'done')
    await round(r)
    orca.put(BOT, 'b', 'needs_you')
    await round(r)
    leaveTerminal(r)
    await pass(r, 15)
    await round(r)
    expect(r.said()).toMatchObject([{ kind: 'botAsk', text: '有 1 件事等你定，另外做完了 1 件。' }])
    expect(r.said()).toHaveLength(1)
  })

  it('does not say on leaving what was answered meanwhile', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    r.main({ fullscreen: true, unseen: true })
    orca.put(BOT, 'a', 'needs_you')
    await round(r)
    orca.put(BOT, 'a', 'in_progress')
    r.main()
    await pass(r, 15)
    expect(r.said()).toEqual([])
  })
})

describe('when it reads', () => {
  it('reads nothing while the screen is locked or the Mac sleeps, and soon after it wakes', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    r.system('suspend')
    const before = orca.calls.length
    orca.put(BOT, 'a', 'needs_you')
    r.time.advance(3600)
    await round(r)
    expect(orca.calls).toHaveLength(before)
    r.system('unlock')
    await pass(r, 40)
    expect(r.said()).toHaveLength(1)
  })

  it('reads once in three minutes with one call', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'a', 'in_progress')
    const r = await start(orca)
    const before = orca.calls.length
    await pass(r, 3600)
    const reads = orca.calls.length - before
    expect(reads).toBeGreaterThanOrEqual(18)
    expect(reads).toBeLessThanOrEqual(20)
  })

  it('waits longer after each failure, logs the kind once, and reads again when it works', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    orca.failing.set(BOT, 'unreachable')
    const before = orca.calls.length
    await pass(r, 3600)
    // The next try is 6 minutes later, then 12, 24, and 30 at most.
    expect(orca.calls.length - before).toBeLessThanOrEqual(5)
    expect(logs(r).filter(entry => entry.event === 'bots-failed')).toEqual([expect.objectContaining({ why: 'unreachable' })])
    expect(r.said()).toEqual([])
    orca.failing.clear()
    orca.put(BOT, 'a', 'needs_you')
    await pass(r, BOTS_MAX_SECONDS + 12)
    expect(r.said()).toHaveLength(1)
  })

  it('does not wait out the pause when the network comes back', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    orca.failing.set(BOT, 'unreachable')
    await pass(r, 1500)
    r.net.online = false
    await pass(r, 30)
    orca.failing.clear()
    orca.put(BOT, 'a', 'needs_you')
    r.net.online = true
    await pass(r, 30)
    expect(r.said()).toHaveLength(1)
  })

  it('goes on with the other bots when one is not there', async () => {
    const orca = fakeOrca()
    orca.bot('other-bot')
    const r = await start(orca, {}, 'gone-bot@example-server, other-bot')
    orca.put('other-bot', 'a', 'needs_you')
    await round(r)
    expect(r.said()).toHaveLength(1)
    expect(logs(r).some(entry => entry.why === 'no-bot')).toBe(true)
    expect(Object.keys(r.stored.bots!)).toEqual(['other-bot'])
  })

  it.each([
    ['a list that is no list', { items: 'nonsense' }],
    ['nothing', null],
    ['items without an id', { items: [{ title: 'x' }] }],
  ])('takes %s as a failure and keeps what it knew', async (_name, result) => {
    const orca = fakeOrca()
    orca.put(BOT, 'a', 'needs_you')
    const r = await start(orca)
    const kept = structuredClone(r.stored.bots)
    orca.raw.set(BOT, result)
    await round(r)
    expect(r.stored.bots).toEqual(kept)
    expect(logs(r).some(entry => entry.why === 'bad-reply')).toBe(true)
    orca.raw.clear()
    await pass(r, BOTS_MAX_SECONDS)
    expect(r.said()).toEqual([])
  })
})

describe('many items', () => {
  it('reads every page of what needs you at the start, so that none of it is news later', async () => {
    const orca = fakeOrca()
    for (let i = 0; i < 230; i += 1)
      orca.put(BOT, `ask-${i}`, 'needs_you')
    const r = await start(orca)
    expect(r.stored.bots![BOT]!.needs).toHaveLength(230)
    orca.touch(BOT, 'ask-0')
    await round(r)
    expect(r.said()).toEqual([])
  })

  it('reads every page of what changed since the last read', async () => {
    const orca = fakeOrca()
    orca.put(BOT, 'first', 'planned')
    const r = await start(orca)
    for (let i = 0; i < 150; i += 1)
      orca.put(BOT, `done-${i}`, 'done')
    await round(r)
    expect(r.texts()).toEqual(['做完了 150 件。'])
    expect(orca.calls.some(args => args.includes('--cursor'))).toBe(true)
  })

  it('asks for a short page when little changed, and for no more', async () => {
    const orca = fakeOrca()
    for (let i = 0; i < 40; i += 1)
      orca.put(BOT, `old-${i}`, 'planned')
    const r = await start(orca)
    const before = orca.calls.length
    await round(r)
    expect(orca.calls.slice(before)).toEqual([['bot', 'item', 'list', '--environment', 'example-server', '--bot', 'example-bot', '--all', '--limit', '10', '--json']])
  })
})

describe('a restart', () => {
  it('does not say again what was said', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const first = await start(orca)
    orca.put(BOT, 'a', 'needs_you')
    orca.put(BOT, 'b', 'done')
    await round(first)
    expect(first.said()).toHaveLength(1)
    const second = await start(orca, { bots: first.stored.bots })
    await round(second)
    expect(second.said()).toEqual([])
  })

  it('says what was read and not said before the restart', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const first = await start(orca)
    first.main({ meeting: true })
    orca.put(BOT, 'a', 'needs_you')
    await round(first)
    const second = await start(orca, { bots: first.stored.bots })
    await round(second)
    // Nothing of the title was kept: it is there again because the item is on the page that was read.
    expect(second.texts()).toEqual(['有事等你定：「title of a」。'])
  })

  it('has words for an item whose title is not known', () => {
    expect(botsLine(1, 0, undefined)).toBe('有事等你定。')
    expect(botsLine(0, 1, '')).toBe('做完了一件。')
  })
})

describe('what is private', () => {
  it('puts a title in the bubble only: not in a log, not in the kept file, not in another message', async () => {
    const orca = fakeOrca()
    orca.bot(BOT)
    const r = await start(orca)
    orca.put(BOT, 'a', 'needs_you', { title: 'a very private title' })
    await round(r)
    orca.failing.set(BOT, 'timeout')
    await round(r)
    expect(r.said()[0]!.text).toContain('a very private title')
    expect(r.said()[0]!.japanese).not.toContain('private')
    expect(JSON.stringify(r.sent.filter(message => message.type !== 'desk.say'))).not.toContain('private')
    expect(JSON.stringify(r.stored)).not.toContain('private')
    const logged = JSON.stringify(logs(r))
    expect(logged).not.toContain('example-bot')
    expect(logged).not.toContain('example-server')
  })
})

import type { Helper } from '../watch/helpers'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { createTipHelper } from './tip-helper'

function setup() {
  const time = new FakeTime()
  const sent: Array<Record<string, unknown>> = []
  const events: string[] = []
  let line = (_text: string): void => {}
  let gaveUp = (): void => {}
  const helper = createTipHelper(
    (onLine, onGaveUp): Helper => {
      line = onLine
      gaveUp = onGaveUp
      return { send: text => sent.push(JSON.parse(text) as Record<string, unknown>), stop: () => events.push('stopped') }
    },
    time,
    { key: key => events.push(key), press: (panel, button) => events.push(`${button} ${panel}`), restarted: () => events.push('restarted') },
  )
  const answer = (value: object): void => line(JSON.stringify(value))
  return { time, sent, events, helper, answer, gaveUp: () => gaveUp() }
}

describe('the lines of natsume-tip', () => {
  it('gives each request its answer by number', async () => {
    const { sent, helper, answer } = setup()
    const target = helper.desk.target()
    const count = helper.desk.count()
    answer({ id: sent[1]!.id, count: 4 })
    answer({ id: sent[0]!.id, target: 3 })
    expect(await target).toBe(3)
    expect(await count).toBe(4)
    expect(sent.map(request => request.do)).toEqual(['target', 'count'])
  })

  it('uses the same snapshot for a temporary write and its recovery', async () => {
    const { sent, helper, answer } = setup()
    const write = helper.desk.write('第一行\n第二行', 12, 7)
    expect(sent[0]).toMatchObject({ do: 'write', expected: 12, snapshot: 7 })
    answer({ id: sent[0]!.id })
    expect(await write).toBeUndefined()
    const restore = helper.desk.restore(7)
    expect(sent[1]).toMatchObject({ do: 'restore', snapshot: 7 })
    answer({ id: sent[1]!.id, ok: true })
    expect(await restore).toBe(true)
  })

  it('reads widths in hundredths of a point', async () => {
    const { sent, helper, answer } = setup()
    const widths = helper.view.measure(['夏', 'a'])
    expect(sent[0]).toMatchObject({ do: 'measure', chars: '夏a' })
    answer({ id: sent[0]!.id, widths: [1400, 780] })
    expect(await widths).toEqual([14, 7.8])
  })

  it('passes on Escape, Return, and the clicks, and nothing else', () => {
    const { events, answer } = setup()
    answer({ key: 'escape' })
    answer({ key: 'return' })
    answer({ key: 'a' })
    answer({ panel: 2, press: 'copy' })
    answer({ panel: 2, press: 'other' })
    expect(events).toEqual(['escape', 'return', 'copy 2'])
  })

  it('fails what waited when the helper was started again, gave up, or does not answer', async () => {
    const { time, events, helper, answer, gaveUp } = setup()
    answer({ ready: true })
    const first = expect(helper.desk.target()).rejects.toThrow('helper-restarted')
    answer({ ready: true })
    await first
    expect(events).toEqual(['restarted'])
    const second = expect(helper.desk.target()).rejects.toThrow('helper-gone')
    gaveUp()
    await second
    const third = expect(helper.desk.target()).rejects.toThrow('helper-timeout')
    time.advance(4)
    await third
  })
})

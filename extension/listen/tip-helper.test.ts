import type { Helper } from '../watch/helpers'

import { describe, expect, it } from 'vitest'

import { FakeTime } from '../watch/test-support'
import { PendingPanel } from './pending'
import { DEFAULT_TALK_CONFIG } from './talk-config'
import { createTipHelper } from './tip-helper'

function setup(onLost?: () => void) {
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
    {
      key: key => events.push(key),
      press: (panel, button) => events.push(`${button} ${panel}`),
      restarted: () => {
        events.push('restarted')
        onLost?.()
      },
    },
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

function pendingCopy() {
  const rig = setup(() => panel.lost())
  const { helper, time, answer, sent } = rig
  const panel = new PendingPanel({
    view: helper.view,
    copy: helper.copy,
    time,
    config: () => DEFAULT_TALK_CONFIG,
    log: () => {},
  })
  answer({ ready: true })
  const show = async () => {
    const shown = panel.show('first\nsecond', { reason: '' })
    answer({ id: sent.at(-1)!.id, widths: [] })
    await shown
    return panel.current()!.drawing.panel
  }
  return { ...rig, panel, show }
}

describe('manual copy lifetime', () => {
  it('gives up on a slow answer, ignores it when it comes and permits a fresh attempt', async () => {
    const { show, panel, time, sent, answer } = pendingCopy()
    const number = await show()
    const first = panel.choose(number, 'copy')
    const request = sent.at(-1)!
    expect(request).toMatchObject({ do: 'copy', panel: number, text: 'first\nsecond', deadline: time.now() + 3 })
    time.advance(3)
    await first
    expect(panel.current()?.drawing.footer.tone).toBe('error')
    const retry = panel.choose(number, 'copy')
    const next = sent.at(-1)!
    expect(next.id).not.toBe(request.id)
    time.advance(2)
    answer({ id: request.id, ok: true })
    expect(panel.current()?.copied).toBe(false)
    answer({ id: next.id, ok: true })
    await retry
    expect(panel.current()?.copied).toBe(true)
    time.advance(2)
    expect(time.pending).toBe(0)
  })

  it('says it did not copy when the helper wrote nothing, and keeps the text to try again', async () => {
    const { show, panel, sent, answer } = pendingCopy()
    const number = await show()
    const copying = panel.choose(number, 'copy')
    answer({ id: sent.at(-1)!.id, ok: false })
    await copying
    expect(panel.current()).toMatchObject({ text: 'first\nsecond', copied: false, drawing: { buttons: true, footer: { tone: 'error' } } })
    const retry = panel.choose(number, 'copy')
    answer({ id: sent.at(-1)!.id, ok: true })
    await retry
    expect(panel.current()?.copied).toBe(true)
  })

  it('does not show late success even if the timeout callback has not run yet', async () => {
    const { show, panel, time, sent, answer } = pendingCopy()
    const number = await show()
    const copying = panel.choose(number, 'copy')
    time.time += 4
    answer({ id: sent.at(-1)!.id, ok: true })
    await copying
    expect(panel.current()?.drawing.footer.tone).toBe('error')
    await panel.choose(number, 'cancel')
    expect(time.pending).toBe(0)
  })

  it.each(['cancel', 'replace', 'expire', 'restart', 'exit'])('takes no late answer after %s', async (action) => {
    const { show, panel, time, sent, answer, gaveUp } = pendingCopy()
    const number = await show()
    time.advance(29)
    const copying = panel.choose(number, 'copy')
    const request = sent.at(-1)!
    expect(request.deadline).toBe(time.now() + 1)
    if (action === 'cancel')
      await panel.choose(number, 'cancel')
    else if (action === 'replace')
      await show()
    else if (action === 'expire')
      time.advance(1)
    else if (action === 'restart')
      answer({ ready: true })
    else
      gaveUp()
    if (action !== 'restart' && action !== 'exit')
      expect(sent).toContainEqual(expect.objectContaining({ do: 'pendingClose' }))
    const length = sent.length
    answer({ id: request.id, ok: true })
    await copying
    time.advance(5)
    expect(sent).toHaveLength(length)
    expect(panel.current()?.copied).toBe(action === 'replace' ? false : undefined)
    expect(time.pending).toBe(action === 'replace' ? 1 : 0)
  })
})

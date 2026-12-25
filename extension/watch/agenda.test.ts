import { describe, expect, it } from 'vitest'

import { joinLink, parseAnswer, parseEvents, parseReminders } from './agenda'

describe('what the helper answers', () => {
  it('is read, and anything else is no answer', () => {
    expect(parseAnswer('{"ok":true,"items":[]}')).toEqual({ ok: true, data: { ok: true, items: [] } })
    expect(parseAnswer('{"ok":false,"error":"denied","detail":"restricted"}')).toEqual({ ok: false, error: 'denied', detail: 'restricted' })
    for (const text of ['', '{', '[]', '{"items":[]}'])
      expect(parseAnswer(text), text).toBeUndefined()
  })

  it('keeps only the entries that can be used', () => {
    expect(parseReminders({ items: [{ id: 'A', title: '交报告', due: 5, list: 'x' }, { title: 'no id' }, null] }))
      .toEqual([{ id: 'A', title: '交报告', due: 5 }])
    expect(parseEvents({ items: [{ id: 'e', start: 5, end: 9, title: '组会', loc: 'x' }, { id: 'no start' }] }))
      .toEqual([{ id: 'e', start: 5, end: 9, title: '组会', loc: 'x' }])
    expect(parseReminders({})).toEqual([])
  })
})

describe('the link that "join" may open', () => {
  it('is one of a meeting service, over http or https', () => {
    for (const link of ['https://zoom.us/j/1', 'http://us02web.zoom.us/j/1', 'HTTPS://Teams.Microsoft.com:443/l/x', 'https://meet.google.com/a-b', 'https://meeting.tencent.com/dm/x'])
      expect(joinLink(link), link).toBe(link)
  })

  it('is no other one', () => {
    for (const link of [
      'https://example.com/zoom.us',
      'https://zoom.us.example.com/',
      'https://notzoom.us/',
      'https://zoom.us@example.com/',
      'https://user@zoom.us/',
      'zoommtg://zoom.us/join',
      'https:///j/1',
      'https://zoom.us/j/1 x',
      'https://zoom.us/\n',
      'https://zoom%2eus/',
      `https://zoom.us/${'a'.repeat(2048)}`,
      42,
      undefined,
    ])
      expect(joinLink(link), String(link)).toBeUndefined()
  })
})

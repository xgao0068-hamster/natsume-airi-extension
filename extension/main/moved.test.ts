import { describe, expect, it } from 'vitest'

import { readMoved } from './moved'

const read = async (text: string | undefined) => [...await readMoved('/home/user/natsume/moved', async () => {
  if (text === undefined)
    throw Object.assign(new Error('missing'), { code: 'ENOENT' })
  return text
})]

describe('the file of what was moved', () => {
  it('moves nothing when it is missing', async () => {
    expect(await read(undefined)).toEqual([])
  })

  it('moves nothing for a bad content', async () => {
    for (const text of ['', '\u0000\u0001', 'voice app-open', 'Voice', '{"voice":true}', `voice\n${'x'.repeat(5000)}`])
      expect(await read(text), JSON.stringify(text).slice(0, 40)).toEqual([])
  })

  it('moves the one item that it names', async () => {
    expect(await read('voice\n')).toEqual(['voice'])
    expect(await read('  app-open \r\n')).toEqual(['app-open'])
  })

  it('moves the desktop watchers, one line each', async () => {
    expect(await read('net\nunlock\nsitting\nmeal\nbattery\n')).toEqual(['unlock', 'sitting', 'meal', 'battery', 'net'])
    expect(await read('focus\nscreen\nvolume\nmeeting\napps\ngame\n')).toEqual(['game', 'apps', 'meeting', 'volume', 'screen', 'focus'])
  })

  it('moves the count of the keys (PRO-1340)', async () => {
    expect(await read('notice\ntyping\n')).toEqual(['typing', 'notice'])
  })

  it('moves the card, reminders, events, and what she notices (PRO-1329)', async () => {
    expect(await read('notice\ncalendar\nreminders\nchoice\n')).toEqual(['choice', 'reminders', 'calendar', 'notice'])
  })

  it('moves each item of its lines, and ignores a line that it does not know', async () => {
    expect(await read('voice\nfuture\napp-open\n')).toEqual(['voice', 'app-open'])
  })
})

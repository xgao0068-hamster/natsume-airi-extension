/** What ends the script of "now playing", and what is left of it when it runs again. */
import { expect, it } from 'vitest'

import { rig } from './test-support'

const A = 'com.netease.163music'
const B = 'com.apple.Music'
const song = { playing: true, music: true, track: 1 }

function playing(...apps: string[]) {
  const t = rig({ items: ['music'] })
  const open = (...ids: string[]) => t.sense({ kind: 'music', apps: ids })
  t.player.now = song
  open(...apps)
  t.time.advance(1)
  return { ...t, open, events: () => t.of('desk.music').map(message => message.event) }
}

it('keeps the script and the song while the applications change', () => {
  const t = playing(A, B)
  t.open(B, A)
  t.open(B)
  t.player.says({ ...song, track: 2 })
  expect(t.events()).toEqual(['start', 'change'])
  expect(t.player.starts).toBe(1)
})

it('takes nothing of a script that was ended', () => {
  const t = playing(A)
  t.open()
  t.player.now = undefined
  t.open(A)
  // A change of her window, before the new script said a line.
  t.main()
  expect(t.events()).toEqual(['start', 'stop'])
  expect(t.player.starts).toBe(2)
})

it.each(['empty', 'stop', 'lost'])('ends the script and stops the song at once: %s', (change) => {
  const t = playing(A)
  if (change === 'empty')
    t.open()
  if (change === 'stop')
    t.host.stop()
  if (change === 'lost')
    t.host.lost('music')
  // The host says `stop` once more for a watcher that is lost.
  const events = change === 'lost' ? ['start', 'stop', 'stop'] : ['start', 'stop']
  expect(t.events()).toEqual(events)
  expect(t.player.listener).toBeUndefined()
  t.time.advance(60)
  expect(t.events()).toEqual(events)
})

// The wait for the end of a gap does not outlive the script.
it('says no pause after a stop', () => {
  const t = playing(A)
  t.player.says({ playing: false })
  t.time.advance(1)
  t.system('lock')
  t.time.advance(10)
  expect(t.events()).toEqual(['start', 'stop'])
})

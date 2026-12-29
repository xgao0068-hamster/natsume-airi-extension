import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'

import { describe, expect, it, vi } from 'vitest'

import { parseFail, streamLines } from './system'

vi.mock('node:child_process', () => ({ spawn: vi.fn() }))

it('closes stdin first and waits for close even after the capture deadline', () => {
  vi.useFakeTimers()
  try {
    for (const stuck of [false, true]) {
      const stdin = Object.assign(new EventEmitter(), { end: vi.fn() })
      const child = Object.assign(new EventEmitter(), { stdin, stdout: new EventEmitter(), kill: vi.fn() })
      vi.mocked(spawn).mockReturnValueOnce(child as unknown as ReturnType<typeof spawn>)
      const ended = vi.fn()
      const stop = streamLines('natsume-beats', [], vi.fn(), ended, 5000)
      stop()
      expect(stdin.end).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(4999)
      expect(child.kill).not.toHaveBeenCalled()
      if (stuck) {
        vi.advanceTimersByTime(1)
        expect(child.kill).toHaveBeenCalledWith('SIGKILL')
      }
      expect(ended).not.toHaveBeenCalled()
      child.emit('close')
      expect(ended).toHaveBeenCalledOnce()
      expect(vi.getTimerCount()).toBe(0)
    }
  }
  finally {
    vi.useRealTimers()
  }
})

describe('the log of failed commands', () => {
  it('reads a line of the hook, and no other', () => {
    expect(parseFail('{"ev":"fail","cmd":"make","code":2,"tty":"t1","app":"x","t":5}')).toEqual({ ev: 'fail', cmd: 'make', code: 2, tty: 't1', t: 5 })
    expect(parseFail('{"ev":"ok","tty":"t1","t":5}')).toEqual({ ev: 'ok', tty: 't1', t: 5 })
    for (const line of ['', '{', '{"ev":"fail"}', '{"ev":"run","tty":"t1"}'])
      expect(parseFail(line), line).toBeUndefined()
  })
})

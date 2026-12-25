import { describe, expect, it } from 'vitest'

import { parseFail } from './system'

describe('the log of failed commands', () => {
  it('reads a line of the hook, and no other', () => {
    expect(parseFail('{"ev":"fail","cmd":"make","code":2,"tty":"t1","app":"x","t":5}')).toEqual({ ev: 'fail', cmd: 'make', code: 2, tty: 't1', t: 5 })
    expect(parseFail('{"ev":"ok","tty":"t1","t":5}')).toEqual({ ev: 'ok', tty: 't1', t: 5 })
    for (const line of ['', '{', '{"ev":"fail"}', '{"ev":"run","tty":"t1"}'])
      expect(parseFail(line), line).toBeUndefined()
  })
})

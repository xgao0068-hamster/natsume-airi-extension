/** The request, and the cases of `D.call` in `hammerspoon/test/ds_spec.lua`. */
import type { ClientDeps } from './deepseek'

import { describe, expect, it } from 'vitest'

import { at, FakeTime } from '../watch/test-support'
import { buildRequest, createDeepSeekClient, pickedTool, SYSTEM_PROMPT } from './deepseek'

const ENDPOINT = 'https://api.example.com/chat/completions'
const flush = () => new Promise(resolve => setImmediate(resolve))

function setup(answer: { status: number, body: string } | 'silent', key: string | null = 'sk-test') {
  const time = new FakeTime()
  const requests: Parameters<ClientDeps['fetch']>[1][] = []
  let reads = 0
  let late: ((value: { status: number, text: () => Promise<string> }) => void) | undefined
  const client = createDeepSeekClient({
    time,
    readKey: async () => {
      reads++
      return key ?? undefined
    },
    fetch: (_url, init) => {
      requests.push(init)
      return new Promise((resolve) => {
        if (answer === 'silent')
          late = resolve
        else
          resolve({ status: answer.status, text: async () => answer.body })
      })
    },
  })
  return { client, time, requests, reads: () => reads, answerLate: () => late?.({ status: 200, text: async () => '{}' }) }
}

describe('a call to DeepSeek', () => {
  it('sends nothing without a key', async () => {
    const t = setup('silent', null)
    expect(await t.client.call(ENDPOINT, {}, 4)).toEqual({ ok: false, failure: 'nokey' })
    expect(t.requests).toEqual([])
  })

  it('puts the key in the header only and returns the whole reply', async () => {
    const t = setup({ status: 200, body: '{"choices":[]}' })
    expect(await t.client.call(ENDPOINT, { model: 'm' }, 4)).toEqual({ ok: true, reply: { choices: [] } })
    expect(t.requests[0]!.headers.Authorization).toBe('Bearer sk-test')
    expect(t.requests[0]!.body).toBe('{"model":"m"}')
    expect(t.time.pending).toBe(0)
  })

  it('forgets the key after 401 and reads it again', async () => {
    const t = setup({ status: 401, body: '{}' })
    expect(await t.client.call(ENDPOINT, {}, 4)).toMatchObject({ failure: 'auth' })
    await t.client.call(ENDPOINT, {}, 4)
    expect(t.reads()).toBe(2)
  })

  it('times out, and a late answer counts for nothing', async () => {
    const t = setup('silent')
    const result = t.client.call(ENDPOINT, {}, 4)
    await flush()
    t.time.advance(4)
    t.answerLate()
    expect(await result).toEqual({ ok: false, failure: 'timeout' })
    expect(t.requests[0]!.signal.aborted).toBe(true)
  })

  it('is a failure when the reply is not JSON', async () => {
    const t = setup({ status: 200, body: '<html>' })
    expect(await t.client.call(ENDPOINT, {}, 4)).toMatchObject({ failure: 'http' })
  })
})

describe('the request', () => {
  const body = buildRequest({ model: 'm', text: '帮我开那个', skills: [], now: new Date(at(10) * 1000), reminderLists: ['课业', '生活'] })

  it('has the sentence, the time, and the names of the reminder lists, and no application', () => {
    expect(body.messages).toEqual([
      { role: 'system', content: `${SYSTEM_PROMPT}\n现在是 2026-11-02（星期一）10:00。提醒事项的列表：课业、生活。` },
      { role: 'user', content: '帮我开那个' },
    ])
    expect(body.tool_choice).toBe('required')
    expect((body.tools as { function: { name: string } }[]).map(tool => tool.function.name))
      .toEqual(['open_app', 'media_control', 'web_search', 'quit_app', 'chat', 'add_reminder', 'list_reminders', 'cannot_do'])
  })

  it('reads the chosen tool and its arguments', () => {
    const reply = { choices: [{ message: { tool_calls: [{ function: { name: 'open_app', arguments: '{"app":"Safari"}' } }] } }] }
    expect(pickedTool(reply)).toEqual({ name: 'open_app', args: { app: 'Safari' } })
    expect(pickedTool({ choices: [{ message: {} }] })).toBeUndefined()
  })
})

/**
 * Asks DeepSeek what a sentence means that no local rule knows (`natsume-listen/deepseek.lua`, and the
 * one-shot call of `core/ds.lua`). It only suggests.
 *
 * The request carries the sentence, the time, and the names of the reminder lists. It carries no name of
 * an application: this module takes no such list.
 */
import type { Scheduler } from '../watch/say'
import type { Skill } from './skills'

import { isRecord } from './text'

export interface Tool {
  type: 'function'
  function: { name: string, description: string, parameters: { type: 'object', properties: Record<string, unknown>, required?: string[] } }
}

export const SYSTEM_PROMPT = '你把用户对 Mac 桌面助手说的一句话（中文或英文，语音识别出来的，可能有同音错字）变成一个动作。'
  + '只能从给的工具里挑一个。识别常有同音字、英文拼错（Cloud 可能是 Claude，编辑样例可能是 PyCharm）：'
  + '名字像列表里哪个应用就挑哪个，写成列表里的真实名字——执行前用户会先确认，所以可以大胆猜；'
  + '只有完全猜不出、或者要做的事不在工具里时才用 cannot_do。'
  + '如果这句不是要电脑做事，而是在跟夏目（桌面上的助手角色）闲聊、说自己的事、心情、问夏目本人，用 chat。'
  + '「播放」「暂停」「继续」「停一下」「下一首」「切歌」这类是控制正在放的音乐或视频，用 media_control，不要用 open_app 去打开「音乐」；'
  + '只有明说「打开 / 启动 / 切到」某个应用才用 open_app。'
  + '名字以 skill_ 开头的工具是夏目装的插件会的本事（闹钟、天气这类），能用就用它，参数照它的说明填。'
  + 'cannot_do 只用在听不懂、或者要做的事电脑本来就做不到的时候。'

function tool(name: string, description: string, properties: Record<string, unknown>, required?: string[]): Tool {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } }
}

export const TOOLS: readonly Tool[] = [
  tool('open_app', '打开或切到一个应用', { app: { type: 'string', description: '应用名' } }, ['app']),
  tool('media_control', '控制正在放的音乐 / 视频（网易云音乐、音乐、网页应用里的视频）：播放、暂停、下一首、上一首。不会打开应用', { cmd: { type: 'string', enum: ['play', 'pause', 'next', 'prev'] } }, ['cmd']),
  tool('web_search', '用网页应用搜索', { query: { type: 'string' } }, ['query']),
  tool('quit_app', '关掉一个正在运行的应用', { app: { type: 'string' } }, ['app']),
  tool('chat', '不是要做事，是跟夏目闲聊、说自己的事或心情、问夏目本人', { topic: { type: 'string', description: '聊的是什么，可不填' } }),
  tool('add_reminder', '加一条提醒事项 / 待办：要做完的事（「提醒我交报告」「记一下买牛奶」「加到……清单」）。有具体开始时间的活动（开会、约饭、见人）用 skill_add_event 进日历；只要到点叫一下、没说事情的用 skill_set_alarm', {
    title: { type: 'string', description: '要做的事，简短，不带时间' },
    due: { type: 'string', description: '本地时间 YYYY-MM-DD HH:MM；只说了哪天没说几点就只写 YYYY-MM-DD；没说时间就不填' },
    list: { type: 'string', description: '用户点名要放进的列表，没点名就不填' },
  }, ['title']),
  tool('list_reminders', '看今天的待办、提醒事项、还有什么没做', { scope: { type: 'string', description: '可不填' } }),
  tool('cannot_do', '听不懂、或者做不了', { reason: { type: 'string' } }, ['reason']),
]

/** The fixed tools, and one for each skill. */
export function toolList(skills: readonly Skill[]): Tool[] {
  return [...TOOLS, ...skills.map((skill) => {
    // The service does not take empty `properties`.
    const properties = skill.params && Object.keys(skill.params).length > 0 ? skill.params : { note: { type: 'string', description: '可不填' } }
    return tool(`skill_${skill.name}`, skill.label ? `${skill.description}（${skill.label}）` : skill.description, properties, skill.required)
  })]
}

const WEEK = ['日', '一', '二', '三', '四', '五', '六']

export function timeLine(now: Date, reminderLists: readonly string[]): string {
  const two = (value: number): string => String(value).padStart(2, '0')
  const date = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
  const line = `\n现在是 ${date}（星期${WEEK[now.getDay()]}）${two(now.getHours())}:${two(now.getMinutes())}。`
  return reminderLists.length > 0 ? `${line}提醒事项的列表：${reminderLists.join('、')}。` : line
}

export interface RequestInput {
  model: string
  text: string
  skills: readonly Skill[]
  now: Date
  reminderLists: readonly string[]
}

export function buildRequest({ model, text, skills, now, reminderLists }: RequestInput): Record<string, unknown> {
  return {
    model,
    thinking: { type: 'disabled' },
    temperature: 0,
    tool_choice: 'required',
    tools: toolList(skills),
    messages: [
      { role: 'system', content: SYSTEM_PROMPT + timeLine(now, reminderLists) },
      { role: 'user', content: text },
    ],
  }
}

export type CallFailure = 'nokey' | 'timeout' | 'auth' | 'quota' | 'net' | 'http'
export type CallResult = { ok: true, reply: unknown } | { ok: false, failure: CallFailure, status?: number }

export interface ClientDeps {
  fetch: (url: string, init: { method: 'POST', headers: Record<string, string>, body: string, signal: AbortSignal }) => Promise<{ status: number, text: () => Promise<string> }>
  /** The key from the keychain. It is kept in memory and goes into the header only. */
  readKey: () => Promise<string | undefined>
  time: Scheduler
}

export interface DeepSeekClient {
  call: (url: string, body: Record<string, unknown>, timeout: number) => Promise<CallResult>
}

export function createDeepSeekClient({ fetch, readKey, time }: ClientDeps): DeepSeekClient {
  let key: string | undefined

  function send(url: string, body: Record<string, unknown>, timeout: number, secret: string): Promise<CallResult> {
    return new Promise((resolve) => {
      const abort = new AbortController()
      let finished = false
      const finish = (result: CallResult): void => {
        if (finished)
          return
        finished = true
        stop()
        resolve(result)
      }
      const stop = time.after(timeout, () => {
        finish({ ok: false, failure: 'timeout' })
        abort.abort()
      })
      const headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${secret}` }
      fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: abort.signal })
        .then(async (response) => {
          const text = await response.text()
          // A late answer counts for nothing.
          if (finished)
            return
          const { status } = response
          if (status === 401)
            key = undefined // The key changed: it is read again next time.
          if (status !== 200) {
            finish({ ok: false, failure: status === 401 ? 'auth' : status === 402 ? 'quota' : 'http', status })
            return
          }
          try {
            const reply: unknown = JSON.parse(text)
            finish(isRecord(reply) ? { ok: true, reply } : { ok: false, failure: 'http', status })
          }
          catch {
            finish({ ok: false, failure: 'http', status })
          }
        })
        .catch(() => finish({ ok: false, failure: 'net' }))
    })
  }

  return {
    async call(url, body, timeout) {
      key ??= await readKey()
      if (key === undefined)
        return { ok: false, failure: 'nokey' }
      return send(url, body, timeout, key)
    },
  }
}

export interface Picked {
  name: string
  args: Record<string, unknown>
}

/** The tool that the reply chose, or nothing. */
export function pickedTool(reply: unknown): Picked | undefined {
  const choice = isRecord(reply) && Array.isArray(reply.choices) ? (reply.choices[0] as unknown) : undefined
  const message = isRecord(choice) ? choice.message : undefined
  const call = isRecord(message) && Array.isArray(message.tool_calls) ? (message.tool_calls[0] as unknown) : undefined
  const chosen = isRecord(call) ? call.function : undefined
  if (!isRecord(chosen) || typeof chosen.name !== 'string')
    return undefined
  let args: unknown
  try {
    args = typeof chosen.arguments === 'string' ? JSON.parse(chosen.arguments) : undefined
  }
  catch {
    args = undefined
  }
  return { name: chosen.name, args: isRecord(args) ? args : {} }
}

/** What the settings window shows about the key. */
export type KeyState = 'unknown' | 'ok' | 'missing'

export type PickResult = { picked: Picked } | { failure: CallFailure | 'none', status?: number }

export interface PickerDeps {
  client: DeepSeekClient
  time: Scheduler
  settings: () => { url: string, model: string, timeout: number }
  skills: () => readonly Skill[]
  reminderLists: () => readonly string[]
}

export interface Picker {
  pick: (text: string) => Promise<PickResult>
  keyState: () => KeyState
}

export function createPicker({ client, time, settings, skills, reminderLists }: PickerDeps): Picker {
  let state: KeyState = 'unknown'
  return {
    keyState: () => state,
    async pick(text) {
      const { url, model, timeout } = settings()
      const body = buildRequest({ model, text, skills: skills(), now: new Date(time.now() * 1000), reminderLists: reminderLists() })
      const result = await client.call(url, body, timeout)
      if (!result.ok) {
        state = result.failure === 'nokey' ? 'missing' : 'ok'
        return { failure: result.failure, status: result.status }
      }
      state = 'ok'
      const picked = pickedTool(result.reply)
      return picked ? { picked } : { failure: 'none' }
    },
  }
}

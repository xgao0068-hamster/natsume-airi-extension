/** The cases of `listen_skills_spec.lua`, and what happens after DeepSeek. */
import type { ReminderService } from './reminders'
import type { Skill } from './skills'

import { describe, expect, it } from 'vitest'

import { toolList } from './deepseek'
import { HIDDEN } from './hear'
import { createRig } from './test-support'

const ran: string[] = []
const SKILLS: Skill[] = [
  {
    name: 'set_alarm',
    label: '设闹钟',
    description: '过一段时间提醒用户',
    params: { minutes: { type: 'number' }, text: { type: 'string' } },
    required: ['minutes'],
    run: (args, done) => {
      ran.push(`${args.minutes} ${args.text}`)
      done(true, '好，一小时后叫你。')
    },
  },
  {
    name: 'wipe',
    label: '清空',
    description: '危险的',
    confirm: true,
    run: (_args, done) => {
      ran.push('wipe')
      done(true)
    },
  },
  {
    name: 'boom',
    description: '出错的',
    run: () => {
      throw new Error('炸了')
    },
  },
]

function setup() {
  ran.length = 0
  const rig = createRig(JSON.stringify({ '应用': {}, '唤醒词': ['夏目'] }), { skills: SKILLS })
  const say = async (text: string, name: string, args: Record<string, unknown> = {}) => {
    rig.picked = { picked: { name, args } }
    await rig.hearer.handle(text, rig.hearer.begin())
  }
  return { rig, say }
}

function reminders(added: unknown[], fellBack = false): ReminderService {
  return {
    voiceAdd: true,
    defaultList: '生活',
    lists: () => ['生活'],
    dueText: due => due ?? '没有时间',
    errorText: () => '写不进去',
    today: done => done([]),
    add: (item, done) => {
      added.push(item)
      done({ list: '生活', fellBack })
    },
  }
}

describe('the skills of other parts', () => {
  it('are tools beside the fixed ones', () => {
    const tools = Object.fromEntries(toolList(SKILLS).map(tool => [tool.function.name, tool.function]))
    expect(Object.keys(tools)).toEqual(expect.arrayContaining(['open_app', 'cannot_do', 'skill_set_alarm', 'skill_wipe']))
    expect(tools.skill_set_alarm!.description).toContain('过一段时间提醒用户')
    expect(tools.skill_set_alarm!.parameters.required).toEqual(['minutes'])
    expect(tools.skill_boom!.parameters.properties).toHaveProperty('note')
  })

  it('show a preview, then run, and she says what the skill gave', async () => {
    const { rig, say } = setup()
    await say('一小时后提醒我喝水', 'skill_set_alarm', { minutes: 60, text: '喝水' })
    expect(ran).toEqual([])
    expect(rig.calls).toContain('preview 设闹钟：60 · 喝水')
    rig.time.advance(1)
    expect(ran).toEqual(['60 喝水'])
    expect(rig.calls.at(-1)).toBe('react success 好，一小时后叫你。')
  })

  it('wait for Return when they ask for it, and Esc drops them', async () => {
    const { rig, say } = setup()
    await say('把东西清空', 'skill_wipe')
    rig.time.advance(1)
    expect(ran).toEqual([])
    expect(rig.hearer.previewKey('return')).toBe(true)
    expect(ran).toEqual(['wipe'])
    ran.length = 0
    await say('把东西清空', 'skill_wipe')
    expect(rig.hearer.previewKey('escape')).toBe(true)
    expect(rig.hearer.previewKey('return')).toBe(false)
    expect(ran).toEqual([])
  })

  it('do not run while their card cannot be shown', async () => {
    const { rig, say } = setup()
    rig.hidden = true
    await say('一小时后提醒我喝水', 'skill_set_alarm', { minutes: 60, text: '喝水' })
    rig.time.advance(1)
    expect(ran).toEqual([])
    expect(rig.calls).not.toContain('preview 设闹钟：60 · 喝水')
    expect(rig.calls.at(-1)).toBe(`react failure ${HIDDEN}`)
    expect(rig.hearer.previewKey('return')).toBe(false)
  })

  it('that throw do not break the command', async () => {
    const { rig, say } = setup()
    await say('炸一下', 'skill_boom')
    rig.time.advance(1)
    expect(rig.calls.at(-1)).toContain('插件出错了')
    expect(rig.logs).toContainEqual({ event: 'skill.failed', fields: { skill: 'boom', error: 'Error' } })
  })
})

describe('after DeepSeek', () => {
  const CANNOT = ['react failure 这个我做不了。', 'tip 这个我做不了。']

  it('says that it cannot do what has no way here, and an open without a name', async () => {
    for (const name of ['open_app', 'web_search', 'quit_app', 'chat', 'cannot_do', 'skill_gone', 'list_reminders', 'add_reminder']) {
      const { rig, say } = setup()
      await say('帮我弄一下那个', name)
      expect(rig.calls.slice(-2), name).toEqual(CANNOT)
    }
  })

  it('adds a reminder after the preview', async () => {
    const { rig, say } = setup()
    const added: unknown[] = []
    rig.reminders = reminders(added, true)
    await say('记一下买牛奶', 'add_reminder', { title: ' 买牛奶 ', list: '购物' })
    expect(rig.calls).toContain('preview 加提醒：买牛奶 · 没有时间 · 购物')
    rig.time.advance(1)
    expect(added).toEqual([{ title: '买牛奶', due: undefined, list: '购物' }])
    expect(rig.calls.slice(-2)).toEqual(['react success 记下了。', 'tip 没找到「购物」，放进了「生活」'])
  })

  it('opens the application that DeepSeek heard, with the action of the local rules', async () => {
    const { rig, say } = setup()
    await say('帮我弄一下那个网页', 'open_app', { app: ' Safari ' })
    expect(rig.calls).toContain('preview 打开 Safari')
    rig.time.advance(1)
    expect(rig.calls.slice(-2)).toEqual(['open Safari', 'react success 好了。'])
  })

  it('previews a media command and then sends it', async () => {
    const { rig, say } = setup()
    await say('把那个停一停好吗', 'media_control', { cmd: 'pause' })
    expect(rig.calls).toContain('preview 暂停')
    rig.time.advance(1)
    expect(rig.calls.slice(-2)).toEqual(['media pause', 'react success 好了。'])
  })

  it('drops the answer for an older segment', async () => {
    const { rig } = setup()
    rig.picked = { picked: { name: 'skill_wipe', args: {} } }
    const waiting = rig.hearer.handle('把东西清空', rig.hearer.begin())
    rig.hearer.begin()
    await waiting
    expect(rig.hearer.previewKey('return')).toBe(false)
    expect(ran).toEqual([])
  })

  it('never writes the words to the log', async () => {
    const { rig, say } = setup()
    await say('清空那个秘密清单', 'cannot_do', { reason: '秘密清单不存在' })
    await say('一小时后提醒我秘密', 'skill_set_alarm', { minutes: 60, text: '秘密' })
    rig.time.advance(1)
    await rig.hearer.handle('打开 秘密应用', rig.hearer.begin())
    rig.time.advance(1)
    expect(JSON.stringify(rig.logs)).not.toContain('秘密')
  })
})

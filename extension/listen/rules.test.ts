/** The cases of `listen_rules_spec.lua`, in the same order. The launcher is not running. */
import type { Action } from './rules'

import { describe, expect, it } from 'vitest'

import { createRig, luaFile } from './test-support'
import { stripTail } from './text'

const VOCABULARY = JSON.stringify({
  '应用': { PyCharm: ['编辑样例'], Safari: [] },
  '唤醒词念法': { natsume: ['chamond', 'chamou'], '夏目': ['演示误读'] },
  '快捷指令': [{ '说': '夏目设置', '做': { '夏目': 'settings' } }, { '说': '打开课表', '做': { '网址': 'https://example.com/课表' } }],
})

const WORDS = ['夏目', 'natsume', '夏目同学']
const rig = createRig(VOCABULARY)
const { judge, split, does } = rig

function action(text: string): Action | undefined {
  const judged = judge(text)
  return judged.kind === 'none' ? undefined : judged.action
}

/** It runs at once after the preview, and this is what it does. */
function doNatsume(text: string, command: string, label?: string): void {
  const judged = judge(text)
  expect(judged, text).toMatchObject({ kind: 'do', action: { type: 'natsume', command } })
  if (label !== undefined)
    expect(judged, text).toMatchObject({ label })
}

function opens(text: string, name: string): void {
  expect(judge(text), text).toMatchObject({ kind: 'do', label: `打开 ${name}`, action: { type: 'open-app', name } })
}

function refused(text: string): void {
  expect(judge(text), text).toMatchObject({ kind: 'now', label: '启动器关着', action: { type: 'needs-launcher' } })
}

function media(text: string, command: string): void {
  expect(judge(text), text).toMatchObject({ kind: 'do', action: { type: 'media', command } })
}

describe('the commands of her body', () => {
  it('focuses for half an hour or a number of minutes, and stops', () => {
    doNatsume('专注半小时', 'study:30', '专注 30 分钟')
    doNatsume('专注二十五分钟', 'study:25')
    doNatsume('专注50分钟', 'study:50')
    doNatsume('陪我专注一下', 'study:25')
    doNatsume('不专注了', 'studyStop', '不专注了')
  })

  it('takes the presets: talk less, be quiet, be normal', () => {
    doNatsume('少说点', 'mode:quiet')
    doNatsume('夏目安静点', 'mode:quiet')
    doNatsume('正常点', 'mode:normal')
  })

  it('takes a short command of her body', () => {
    doNatsume('变大', 'bigger', '夏目变大')
    doNatsume('小一点', 'smaller')
    doNatsume('置顶', 'top')
    doNatsume('回桌面', 'desktop')
    doNatsume('静音', 'mute')
    doNatsume('出声', 'unmute')
    doNatsume('躲起来', 'hide')
  })

  it('shows her for the whole sentence, or a short one with her name', () => {
    doNatsume('出来', 'show', '夏目出来')
    for (const text of ['出来吧', '出来吧！', '显示出来', '夏目出来', '夏目，快出来', '夏目出来吧'])
      doNatsume(text, 'show')
  })

  it('does not show her for a monitor, a return, or a long sentence', () => {
    const texts = ['显示器', '我回来了', '想不出来', '打开显示器设置', '显示', '回来', '快出来', '夏目，打开显示器设置', '夏目，帮我把日历显示出来']
    for (const text of texts)
      expect(action(text), text).not.toEqual({ type: 'natsume', command: 'show' })
  })

  it('reloads Hammerspoon; a long sentence needs her name or "Hammerspoon"', () => {
    for (const text of ['重载一下', '重新加载', '夏目，重新加载一下', '重新加载 Hammerspoon'])
      expect(judge(text), text).toMatchObject({ kind: 'do', label: '重载 Hammerspoon', action: { type: 'reload' } })
    expect(action('这个网页一直重新加载不出来怎么办')).not.toEqual({ type: 'reload' })
  })

  it('takes a long sentence only with her name', () => {
    doNatsume('夏目你能不能变大一点点呀', 'bigger')
    expect(judge('我觉得这张图片放大以后更清楚').kind).toBe('none')
  })

  it('mutes on a negation of making a sound', () => {
    doNatsume('不要出声', 'mute', '夏目静音')
    doNatsume('夏目别说话了', 'mute')
    doNatsume('别出声', 'mute')
  })

  it('takes no other command from a negation', () => {
    expect(judge('不要变大').kind).toBe('none')
    expect(judge('别置顶').kind).toBe('none')
  })

  it('drops the punctuation and the spaces at the ends', () => {
    doNatsume('  变大。', 'bigger')
    doNatsume('静音！', 'mute')
  })

  it('counts a length limit in bytes, as Lua does', () => {
    doNatsume('帮我变大', 'bigger')
    expect(judge('帮我把它变大').kind).toBe('none')
  })
})

describe('the shortcuts of the vocabulary', () => {
  it('takes a shortcut before "open"', () => {
    expect(judge('打开课表')).toMatchObject({ kind: 'do', route: 'shortcut', label: '快捷指令「打开课表」' })
    expect(does('打开课表')).toEqual(['url https://example.com/课表', 'react success 好了。'])
  })
})

describe('what is left to do', () => {
  it('shows it without a preview', () => {
    expect(judge('今天有什么事').kind).toBe('now')
    expect(judge('看看待办')).toMatchObject({ label: '看今天的待办' })
    expect(judge('what\'s on my todo').kind).toBe('now')
  })

  it('reads the paper only when the reminders came', () => {
    let items: [] | undefined = []
    rig.reminders = {
      voiceAdd: true,
      defaultList: '',
      lists: () => [],
      dueText: () => '',
      errorText: () => '读取失败',
      today: done => done(items),
      add: () => {},
    }
    rig.reactions.length = 0
    does('看看待办')
    items = undefined
    const failed = does('看看待办')
    rig.reminders = undefined
    expect(rig.reactions[0]).toEqual({ kind: 'success', line: '今天没有到期的事。', feedback: 'readPaper' })
    expect(rig.reactions[1]).toEqual({ kind: 'failure', line: '这个我做不了。', feedback: undefined })
    expect(failed).toContain('tip 读取失败')
  })

  it('opens Reminders for "open", and leaves a new reminder to DeepSeek', () => {
    opens('打开提醒事项', '提醒事项')
    for (const text of ['提醒我明天交作业', '加一个待办', 'remind me to call mom'])
      expect(judge(text).kind, text).not.toBe('now')
  })
})

describe('search', () => {
  it('says that a search needs the launcher', () => {
    for (const text of ['搜索 Hammerspoon 文档', '搜一下天气', '查一下 汇率'])
      refused(text)
  })

  it('says the same for an English search, also after "please"', () => {
    for (const text of ['search for lua patterns', 'Google Melbourne weather', 'please look up moon phases', 'can you search cats'])
      refused(text)
  })

  it('does not cut a Chinese character that ends like a mark', () => {
    for (const word of ['第一', '统一', '丁', '丂', '丌', '丟', '丼']) {
      expect(stripTail(`搜索 ${word}`)).toBe(`搜索 ${word}`)
      expect(stripTail(`搜索 ${word}。`)).toBe(`搜索 ${word}`)
    }
    opens('打开 统一', '统一')
    expect(stripTail('搜一下万一！？')).toBe('搜一下万一')
  })

  it('says the same for a bare "search"', () => {
    for (const text of ['搜索', '搜', '搜一下', '搜索。', ' 搜索 '])
      refused(text)
  })
})

describe('open and quit', () => {
  it('hands the name after "open" to the system', () => {
    opens('打开 Safari', 'Safari')
    opens('打开safari', 'safari')
    opens('切到 微信', '微信')
    opens('打开 code', 'code')
  })

  it('takes the English verbs and drops "the"', () => {
    opens('open the Warp', 'Warp')
    opens('Launch Xcode', 'Xcode')
    opens('switch to ChatGPT', 'ChatGPT')
  })

  it('opens the application that another name means', () => {
    opens('打开编辑样例', 'PyCharm')
  })

  it('says that quitting needs the launcher', () => {
    for (const text of ['关掉 微信', '退出Safari', 'quit Google Chrome', 'close the Warp'])
      refused(text)
  })
})

describe('the weather', () => {
  it('asks for the weather of today or tomorrow', () => {
    doNatsume('今天天气怎么样', 'weather', '今天天气')
    for (const text of ['夏目，天气如何', '要带伞吗', '今天会下雨吗', '外面多少度'])
      doNatsume(text, 'weather')
    doNatsume('明天天气怎么样', 'weather:tomorrow', '明天天气')
    doNatsume('明天会下雨吗', 'weather:tomorrow')
    doNatsume('what\'s the weather tomorrow', 'weather:tomorrow')
  })

  it('turns the name call on and off by voice', () => {
    doNatsume('打开一直在听', 'wake:on')
    doNatsume('夏目，开启一直在听', 'wake:on')
    doNatsume('关掉一直在听', 'wake:off')
    doNatsume('停止一直在听', 'wake:off')
  })

  it('is not a weather question when it searches or opens something', () => {
    refused('搜一下天气')
    expect(action('用 Safari 搜一下明天天气')).not.toEqual({ type: 'natsume', command: 'weather:tomorrow' })
    opens('打开天气', '天气')
  })
})

describe('play, pause, and the next song', () => {
  it('controls what plays, and opens no music application', () => {
    for (const text of ['播放', '继续播放', '音频播放', '执行。播放'])
      media(text, 'play')
    media('暂停', 'pause')
    media('暂停。', 'pause')
    expect(judge('播放')).toMatchObject({ label: '播放' })
    expect(judge('暂停')).toMatchObject({ label: '暂停' })
  })

  it('knows the ways to say pause', () => {
    const texts = ['停一下', '暂停一下', '先停一下', '停下来', '暂停播放', '停止播放', '别放了', '暂停音乐', '暂停一下视频', '把歌停了', '帮我暂停', '夏目，暂停', 'Pause', 'pause the music']
    for (const text of texts)
      media(text, 'pause')
  })

  it('knows the ways to say play', () => {
    const texts = ['继续', '继续吧', '接着放', '接着播', '播放音乐', '放首歌', '放歌', '开始播放', '恢复播放', '继续播放视频', 'Play', 'resume', 'play music']
    for (const text of texts)
      media(text, 'play')
  })

  it('knows next and previous', () => {
    for (const text of ['下一首', '下一曲', '切歌', '换一首', '换首歌', '下一首歌', 'next', 'next song', 'skip'])
      media(text, 'next')
    expect(judge('下一首')).toMatchObject({ label: '下一首' })
    for (const text of ['上一首', '上一曲', '前一首', 'previous'])
      media(text, 'prev')
  })

  it('tells "open Music", "enlarge", and long sentences apart', () => {
    opens('打开音乐', '音乐')
    doNatsume('放大', 'bigger')
    for (const text of ['播放器怎么用', '我在听歌', '暂停一下我想想怎么说', '停车场在哪', '下一个'])
      expect(judge(text).kind, text).toBe('none')
  })

  it('takes a media command after the wake word too', () => {
    const found = split('夏目，暂停', ['夏目'], true)
    expect(found?.rest).toBe('暂停')
    media(found!.rest, 'pause')
  })
})

describe('what is not a command', () => {
  it('leaves talk and questions to DeepSeek', () => {
    for (const text of ['今天过得怎么样', '你好', 'hello there'])
      expect(judge(text).kind, text).toBe('none')
  })

  it('does nothing while it judges', () => {
    rig.calls.length = 0
    judge('打开 Safari')
    judge('变大')
    judge('搜索 x')
    expect(rig.calls).toEqual([])
  })
})

describe('the wake word at the head of a sentence', () => {
  const found = (text: string) => split(text, WORDS, true)

  it('finds the name alone', () => {
    expect(found('夏目')).toEqual({ word: '夏目', rest: '' })
    expect(found('夏目。')?.rest).toBe('')
    expect(found('  夏目？ ')?.rest).toBe('')
  })

  it('takes every wake word, the longest first', () => {
    expect(found('夏目同学')).toEqual({ word: '夏目同学', rest: '' })
    expect(found('Natsume')).toEqual({ word: 'natsume', rest: '' })
    expect(found('natsume.')?.rest).toBe('')
    expect(found('嘿，夏目')?.rest).toBe('')
  })

  it('takes a command of hers after the name', () => {
    expect(found('夏目，变大')?.rest).toBe('变大')
    doNatsume(found('夏目，变大')!.rest, 'bigger')
    doNatsume(found('夏目同学 静音')!.rest, 'mute')
    doNatsume(found('natsume, 置顶')!.rest, 'top')
    doNatsume(found('夏目专注半小时')!.rest, 'study:30')
  })

  it('leaves other words after the name to DeepSeek', () => {
    expect(found('夏目，笔记')?.rest).toBe('笔记')
    expect(judge(found('夏目，笔记')!.rest).kind).toBe('none')
  })

  it('opens an application after the name', () => {
    opens(found('夏目，打开 Safari')!.rest, 'Safari')
    opens(found('夏目 打开 不存在的软件')!.rest, '不存在的软件')
  })

  it('takes a name that only sounds like hers', () => {
    expect(found('下目打开 Safari。')).toEqual({ word: '下目', rest: '打开 Safari' })
    expect(found('项目打开 Safari')?.rest).toBe('打开 Safari')
    expect(found('项目变大')?.rest).toBe('变大')
    expect(found('夏木')?.rest).toBe('')
    expect(found('项目，笔记')?.rest).toBe('笔记')
  })

  it('takes the name at the head only', () => {
    for (const text of ['我跟夏目说过', '今天夏目没出来', '', '今天下目没出来'])
      expect(found(text), text).toBeUndefined()
    expect(found('natsumi')?.rest).toBe('')
    expect(split('natsumi')).toBeUndefined()
  })
})

describe('what local Whisper wrote', () => {
  it('takes an English spelling on the way of the keyword model', () => {
    for (const text of ['Xamu OpenNetEase Music', 'Shamu,OpenNetEase Music。', 'Chamu!', 'Chamond。打开项目设置', 'Chamou', 'Xamu Launch NetEase Music'])
      expect(split(text, undefined, true), text).toBeDefined()
    expect(split('Shamu,OpenNetEase Music。', undefined, true)?.rest).toBe('OpenNetEase Music')
    expect(split('Chamond。打开项目设置', undefined, true)?.rest).toBe('打开项目设置')
    expect(split('Search Safari', undefined, true)).toBeUndefined()
    expect(split('Launch Claude', undefined, true)).toBeUndefined()
  })

  it('does not widen the match for the key, and not to other words', () => {
    expect(split('Xamu 打开 Safari')).toBeUndefined()
    expect(split('Chamond，打开 Safari')).toBeDefined()
    for (const text of ['下载文件', '系统设置', '今天没出来'])
      expect(split(text, undefined, true), text).toBeUndefined()
  })

  it('finds a shortcut by sound', () => {
    for (const text of ['打开项目设置', '打开夏目设置', '夏目设置', '项目设置'])
      expect(judge(text), text).toMatchObject({ kind: 'do', route: 'shortcut', label: '快捷指令「夏目设置」' })
    opens('打开系统设置', '系统设置')
    expect(judge('打开课表')).toMatchObject({ label: '快捷指令「打开课表」' })
  })

  it('splits a verb that is written together with the name', () => {
    opens('OpenNetEase Music', 'NetEase Music')
    opens('Launch NetEase Music', 'NetEase Music')
    opens('Launch Claude', 'Claude')
    expect(judge('Opener').kind).toBe('none')
  })
})

describe('the words of command-phrases.json', () => {
  it('follows a change of the phrases without a change of the code', () => {
    const original = luaFile('command-phrases.json')
    const changed = JSON.parse(original)
    changed.natsumeCommands.push(['变超大', 'bigger'])
    changed.open.push('帮我开')
    changed.media.pause.phrasing.push('歇会儿')
    expect(rig.phrases.load(JSON.stringify(changed))).toBe(true)
    expect(judge('夏目变超大')).toMatchObject({ label: '夏目变超大' })
    opens('帮我开 Safari', 'Safari')
    expect(judge('歇会儿')).toMatchObject({ label: '暂停' })
    expect(rig.phrases.load('not JSON')).toBe(false)
    expect(judge('歇会儿')).toMatchObject({ label: '暂停' })
    expect(rig.phrases.load(original)).toBe(true)
    expect(judge('歇会儿').kind).toBe('none')
  })
})

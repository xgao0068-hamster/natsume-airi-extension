/** The cases of `vocab_spec.lua`, in the same order. All names are made up. */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { Pinyin } from './pinyin'
import { LISTEN_DIR, memoryFiles, VOCABULARY_PATH as PATH } from './test-support'
import { mergeVocabulary, Vocabulary } from './vocabulary'
import { diskFiles } from './vocabulary-files'

const SEED = join(LISTEN_DIR, 'voice-vocabulary.json')
const PRIVATE_PATH = '/home/user/private-vocab.json'

const SAMPLE = JSON.stringify({
  '说明': '测试用',
  '应用': { 'PyCharm': ['编辑样例', 'PY charm', '样例应用'], '哔哩哔哩': ['B站', 'bilibili'], 'Warp': [], '坏的': '不是数组' },
  '快捷指令': [
    { '说': '打开课表', '做': { '网址': 'https://example.com/课表' }, '回话': '课表打开了。' },
    { '说': '番茄钟', '做': { '快捷指令': '番茄钟' } },
    { '说': '没有做', '回话': '这条缺了做' },
    { '说': '', '做': { '网址': 'https://空的' } },
  ],
})

function open(text: string | undefined, options: { path?: string, privateText?: string } = {}) {
  const path = options.path ?? PATH
  const files = memoryFiles(text === undefined ? {} : { [path]: text })
  if (options.privateText !== undefined)
    files.content.set(PRIVATE_PATH, options.privateText)
  const logs: string[] = []
  const vocabulary = new Vocabulary({ files, path, seedPath: SEED, privatePath: PRIVATE_PATH, pinyin: new Pinyin(), log: event => logs.push(event) })
  const loaded = vocabulary.load()
  return { files, vocabulary, logs, loaded }
}

describe('other names of applications', () => {
  it('lead to the application', () => {
    const { vocabulary } = open(SAMPLE)
    expect(vocabulary.alias('编辑样例')).toBe('PyCharm')
    expect(vocabulary.alias('B站')).toBe('哔哩哔哩')
  })

  it('ignore case, spaces, and ASCII punctuation', () => {
    const { vocabulary } = open(SAMPLE)
    for (const spoken of ['py charm', 'PyCharm', '样例 应用', 'py-charm!'])
      expect(vocabulary.alias(spoken), spoken).toBe('PyCharm')
    expect(vocabulary.alias('Bili bili')).toBe('哔哩哔哩')
  })

  it('do not include an unknown word or the name of the application', () => {
    const { vocabulary } = open(SAMPLE)
    for (const spoken of ['Warp', '照相', ''])
      expect(vocabulary.alias(spoken), spoken).toBeUndefined()
  })

  it('skip an application whose names are not a list', () => {
    expect(open(SAMPLE).vocabulary.alias('不是数组')).toBeUndefined()
  })
})

describe('shortcuts', () => {
  it('match the whole sentence and give the whole entry', () => {
    const { vocabulary } = open(SAMPLE)
    expect(vocabulary.shortcut('打开课表')).toMatchObject({ do: { url: 'https://example.com/课表' }, reply: '课表打开了。' })
    expect(vocabulary.shortcut('打开 课表')?.say).toBe('打开课表')
  })

  it('leave Chinese punctuation to the rules', () => {
    const { vocabulary } = open(SAMPLE)
    expect(vocabulary.alias('编辑样例。')).toBeUndefined()
    expect(vocabulary.shortcut('打开课表。')).toBeUndefined()
  })

  it('drop a particle at the end', () => {
    const { vocabulary } = open(SAMPLE)
    expect(vocabulary.shortcut('番茄钟吧')?.say).toBe('番茄钟')
    expect(vocabulary.shortcut('番茄钟一下')?.say).toBe('番茄钟')
  })

  it('do not match a sentence that only contains them', () => {
    const { vocabulary } = open(SAMPLE)
    expect(vocabulary.shortcut('打开课表的网页')).toBeUndefined()
    expect(vocabulary.shortcut('课表')).toBeUndefined()
  })

  it('skip an entry without an action or without words', () => {
    const { vocabulary } = open(SAMPLE)
    expect(vocabulary.shortcut('没有做')).toBeUndefined()
    expect(vocabulary.shortcut('')).toBeUndefined()
  })
})

describe('reading and writing the file', () => {
  it('keeps the last good one when the file is broken', () => {
    const { files, vocabulary, logs } = open(SAMPLE)
    files.content.set(PATH, '{ not JSON')
    expect(vocabulary.load()).toBe(false)
    expect(vocabulary.alias('编辑样例')).toBe('PyCharm')
    expect(logs).toEqual(['vocabulary.invalid'])
  })

  it('reads a file without applications and shortcuts', () => {
    const { vocabulary, loaded } = open(JSON.stringify({ '说明': '空的' }))
    expect(loaded).toBe(true)
    expect(vocabulary.alias('编辑样例')).toBeUndefined()
    expect(vocabulary.shortcut('打开课表')).toBeUndefined()
    expect(vocabulary.names()).toEqual([])
  })

  it('has default wake words, drops empty and repeated ones, and writes them', () => {
    expect(open(JSON.stringify({ '应用': {} })).vocabulary.wakeWords()).toEqual(['夏目', 'natsume'])
    const { vocabulary } = open(JSON.stringify({ '应用': {}, '唤醒词': ['夏目同学', ' ', 'Natsume', 'natsume'] }))
    expect(vocabulary.wakeWords()).toEqual(['夏目同学', 'Natsume'])
    expect(vocabulary.replace('wakeWords', ['夏目'])).toEqual({ ok: true })
    expect(vocabulary.load()).toBe(true)
    expect(vocabulary.wakeWords()).toEqual(['夏目'])
  })

  it('returns false without a file', () => {
    expect(open(undefined).loaded).toBe(false)
  })

  it('reads the seed of the repository', () => {
    const vocabulary = new Vocabulary({ files: diskFiles, path: SEED, seedPath: SEED, pinyin: new Pinyin() })
    expect(vocabulary.load()).toBe(true)
  })

  it('writes only applications with another name, by name, so that two machines write the same', () => {
    const write = (apps: Record<string, string[]>) => {
      const { files, vocabulary } = open(JSON.stringify({ '应用': apps, '唤醒词': ['夏目'] }))
      expect(vocabulary.replace('apps', ['编辑样例', '编辑别名'], 'PyCharm')).toEqual({ ok: true })
      return { text: files.content.get(PATH)!, vocabulary }
    }
    const first = write({ 'SampleChat 示例信使': ['示例信使'], 'Safari': [], 'PyCharm': ['编辑样例'] })
    const second = write({ 'PyCharm': ['编辑样例'], 'Arc': [], 'SampleChat 示例信使': ['示例信使'] })
    expect(first.text).toBe(second.text)
    expect(first.text).not.toContain('Safari')
    expect(first.text).not.toContain('Arc')
    expect(first.text).toContain('"PyCharm": ["编辑样例", "编辑别名"]')
    expect(first.text.indexOf('"PyCharm":')).toBeLessThan(first.text.indexOf('"SampleChat'))
    expect(first.vocabulary.alias('示例信使')).toBe('SampleChat 示例信使')
  })

  it('keeps everything when a write fails, and tells of a change once', () => {
    const { files, vocabulary } = open(SAMPLE)
    let changes = 0
    vocabulary.onChange = () => changes++
    files.failWith = '模拟替换失败'
    expect(vocabulary.replace('apps', ['新说法'], 'PyCharm')).toEqual({ ok: false, why: '保存语音词表失败：模拟替换失败' })
    expect(files.content.get(PATH)).toBe(SAMPLE)
    expect(vocabulary.alias('编辑样例')).toBe('PyCharm')
    expect(vocabulary.alias('新说法')).toBeUndefined()
    expect(changes).toBe(0)
    files.failWith = undefined
    expect(vocabulary.replace('apps', ['新说法'], 'PyCharm')).toEqual({ ok: true })
    expect(vocabulary.alias('新说法')).toBe('PyCharm')
    vocabulary.fileChanged()
    expect(changes).toBe(1)
  })

  it('replaces a file on disk and leaves no temporary file', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'natsume-vocabulary-'))
    const path = join(folder, 'voice-vocabulary.json')
    diskFiles.write(path, 'one')
    diskFiles.write(path, 'two')
    expect(diskFiles.read(path)).toBe('two')
    expect(await readdir(folder)).toEqual(['voice-vocabulary.json'])
    await rm(folder, { recursive: true })
  })
})

describe('the private vocabulary', () => {
  const PUBLIC = JSON.stringify({ '应用': { Safari: ['浏览'] }, '唤醒词': ['natsume'], '大模型': { '偏好': '回答用简体中文，短。', '预设': [] }, '快捷指令': [] })
  const OWN = JSON.stringify({
    '应用': { Safari: ['浏览', '狩猎'], '假应用甲': ['甲甲'] },
    '唤醒词': ['假名字', 'natsume'],
    '唤醒词念法': { '假名字': ['假民字'] },
    '大模型': { '偏好': '假偏好', '保存到': '~/假文件夹' },
  })

  it('merges names, replaces wake words, and replaces each preference that it names', () => {
    const publicData = JSON.parse(PUBLIC)
    expect(mergeVocabulary(publicData, JSON.parse(OWN))).toMatchObject({
      apps: { Safari: ['浏览', '狩猎'], '假应用甲': ['甲甲'] },
      wakeWords: ['假名字', 'natsume'],
      wakeWordReadings: { '假名字': ['假民字'] },
      llm: { preference: '假偏好', saveTo: '~/假文件夹', presets: [] },
    })
    expect(publicData).toEqual(JSON.parse(PUBLIC))
    expect(mergeVocabulary(publicData, undefined).apps).toEqual({ Safari: ['浏览'] })
  })

  it('is merged when the file is read, and can be absent', () => {
    const { files, vocabulary } = open(PUBLIC, { privateText: OWN })
    expect(vocabulary.alias('狩猎')).toBe('Safari')
    expect(vocabulary.alias('甲甲')).toBe('假应用甲')
    expect(vocabulary.wakeWords()).toEqual(['假名字', 'natsume'])
    expect(vocabulary.llm().preference).toBe('假偏好')
    files.content.delete(PRIVATE_PATH)
    expect(vocabulary.load()).toBe(true)
    expect(vocabulary.alias('狩猎')).toBeUndefined()
    expect(vocabulary.alias('浏览')).toBe('Safari')
    expect(vocabulary.wakeWords()).toEqual(['natsume'])
  })

  it('is not merged over the seed, which a write would publish', () => {
    const { vocabulary, loaded } = open(PUBLIC, { path: SEED, privateText: OWN })
    expect(loaded).toBe(true)
    expect(vocabulary.alias('狩猎')).toBeUndefined()
    expect(vocabulary.wakeWords()).toEqual(['natsume'])
  })

  it('reads a file into inside names and writes the names of the disk again', () => {
    const { files, vocabulary } = open(JSON.stringify({
      '应用': { Safari: ['网页应用'] },
      '大模型': { '预设': [{ '说': '翻译', '提示': '翻成英文' }] },
      '快捷指令': [{ '说': '课表', '做': { '网址': 'https://example.com/' } }],
    }))
    expect(vocabulary.alias('网页应用')).toBe('Safari')
    expect(vocabulary.llm().presets?.[0]).toMatchObject({ hint: '翻成英文' })
    expect(vocabulary.shortcut('课表')?.do.url).toBe('https://example.com/')
    expect(vocabulary.replace('apps', ['网页应用', '浏览'], 'Safari')).toEqual({ ok: true })
    const onDisk = JSON.parse(files.content.get(PATH)!)
    expect(onDisk['应用'].Safari).toEqual(['网页应用', '浏览'])
    expect(onDisk['大模型']['预设']).toEqual([{ '说': '翻译', '提示': '翻成英文' }])
    expect(onDisk['快捷指令'][0]['做']['网址']).toBe('https://example.com/')
    for (const name of ['apps', 'llm', 'shortcuts'])
      expect(onDisk).not.toHaveProperty(name)
  })
})

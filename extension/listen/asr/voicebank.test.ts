/** The cases of `voicebank_spec.lua`. */
import type { BankFs, BankItem, VoiceBankConfig } from './voicebank'

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { createVoiceBank, nodeBankFs } from './voicebank'

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true })
})

function setup(max = 3, maxMB = 100) {
  const root = mkdtempSync(join(tmpdir(), 'natsume-bank-'))
  folders.push(root)
  const config: VoiceBankConfig = { on: true, dir: join(root, '语音库'), max, maxMB }
  const alerts: string[] = []
  const logs: unknown[] = []
  let clock = 1_790_000_000
  let count = 0
  const create = (fs: BankFs = nodeBankFs) => createVoiceBank({
    config: () => config,
    now: () => (clock += 1.25),
    alert: text => void alerts.push(text),
    log: (event, fields) => void logs.push({ event, ...fields }),
    fs,
  })
  const bank = create()
  const index = join(config.dir, 'index.json')
  return {
    config,
    alerts,
    logs,
    create,
    bank,
    index,
    record(bytes = 100): string {
      const path = join(root, `rec-${++count}.wav`)
      writeFileSync(path, 'x'.repeat(bytes))
      return path
    },
    texts: () => bank.load().items.map(item => item.text).sort(),
    wavs: () => readdirSync(config.dir).filter(name => name.endsWith('.wav')).sort(),
    put(name: string, content: string): void {
      mkdirSync(config.dir, { recursive: true })
      writeFileSync(join(config.dir, name), content)
    },
    orphan(path: string): void {
      mkdirSync(config.dir, { recursive: true })
      renameSync(path, join(config.dir, '20261205-123456-001.wav'))
    },
  }
}

const fail = (code: string): never => {
  throw Object.assign(new Error(code), { code })
}

describe('the voice bank', () => {
  it('moves a recording in and writes it down', () => {
    const { bank, config, record } = setup()
    const path = record()
    expect(bank.take(path, { mode: '按键', text: '打开 Safari', engine: 'sensevoice' })).toBe(true)
    expect(existsSync(path)).toBe(false)
    const [item, ...rest] = bank.load().items
    expect(rest).toEqual([])
    expect(item).toMatchObject({ mode: '按键', text: '打开 Safari', engine: 'sensevoice' })
    expect(existsSync(join(config.dir, item!.file))).toBe(true)
  })

  it('drops the longest unused when there are too many', () => {
    const { bank, record, texts, wavs } = setup(3)
    for (const text of ['一', '二', '三', '四'])
      bank.take(record(), { text })
    expect(texts()).toEqual(['二', '三', '四'].sort())
    expect(wavs()).toHaveLength(3)
  })

  it('does not drop one that was just used', () => {
    const { bank, record, texts } = setup(3)
    for (const text of ['一', '二', '三'])
      bank.take(record(), { text })
    expect(bank.touch(bank.load().items[0]!.id!)).toBe(true)
    bank.take(record(), { text: '四' })
    expect(texts()).toEqual(['一', '三', '四'].sort())
  })

  it('drops old ones when the total size is over', () => {
    const { bank, record, texts } = setup(100, 250 / 1048576)
    for (const text of ['一', '二', '三'])
      bank.take(record(100), { text })
    expect(texts()).toEqual(['二', '三'].sort())
  })

  it('keeps your own reading for good, outside the limits', () => {
    const { bank, config, put, record } = setup(2)
    put('真声-1.wav', 'x')
    put('index.json', JSON.stringify({ items: [{ id: '真声-1', file: '真声-1.wav', mode: '真声', ref: '打开 Safari', pin: true, last: 1 }] }))
    for (const text of ['一', '二', '三'])
      bank.take(record(), { text })
    const { items } = bank.load()
    expect(items.filter(item => item.pin).map(item => item.ref)).toEqual(['打开 Safari'])
    expect(items.filter(item => !item.pin).map(item => item.text).sort()).toEqual(['二', '三'].sort())
    expect(existsSync(join(config.dir, '真声-1.wav'))).toBe(true)
  })

  it('removes the recording when the bank is off', () => {
    const { bank, config, record } = setup()
    config.on = false
    const path = record()
    expect(bank.take(path, { text: '打开' })).toBe(false)
    expect(existsSync(path)).toBe(false)
    expect(bank.load().items).toEqual([])
  })

  it('does nothing for a file that is gone', () => {
    const { bank, record } = setup()
    const path = record()
    expect(bank.take(path, { text: '好的' })).toBe(true)
    expect(bank.take(path, { text: '好的' })).toBe(false)
    expect(bank.load().items).toHaveLength(1)
  })

  it('drops the record of a file that you removed by hand', () => {
    const { bank, config, record, texts } = setup()
    bank.take(record(), { text: '一' })
    rmSync(join(config.dir, bank.load().items[0]!.file))
    bank.take(record(), { text: '二' })
    expect(texts()).toEqual(['二'])
  })

  it.each(['open', 'write', 'close', 'rename'])('keeps the old index and recordings when the index fails at %s', (stage) => {
    const { bank, create, index, record, wavs } = setup(1)
    expect(bank.take(record(), { text: '旧' })).toBe(true)
    const before = readFileSync(index, 'utf8')
    const files = wavs()
    const faulty = create({
      ...nodeBankFs,
      write(path, text) {
        if (path !== `${index}.tmp` || stage === 'rename')
          return nodeBankFs.write(path, text)
        if (stage !== 'open')
          nodeBankFs.write(path, stage === 'write' ? '{' : text)
        return fail('EIO')
      },
      rename(from, to) {
        if (to === index && stage === 'rename')
          return fail('EIO')
        return nodeBankFs.rename(from, to)
      },
    })
    const input = record()
    expect(faulty.take(input, { text: '新' })).toBe(false)
    expect(readFileSync(index, 'utf8')).toBe(before)
    expect(wavs()).toEqual(files)
    expect(existsSync(input)).toBe(false)
    expect(existsSync(`${index}.tmp`)).toBe(false)
  })

  it('reconciles at the start after a move that was cut off, and gives the same result twice', () => {
    const { config, create, index, orphan, put, record, wavs } = setup(10)
    const items: BankItem[] = [
      { file: '常驻.wav', pin: true, ref: '校对稿' },
      { file: '缺失.wav' },
      { file: '旧.wav', last: 1 },
      { file: '新.wav', last: 2 },
    ]
    put('index.json', JSON.stringify({ items }))
    for (const name of ['常驻.wav', '旧.wav', '新.wav', '真声-cmd17.wav'])
      put(name, '12345')
    orphan(record())
    put('说明.txt', '保留')
    config.maxMB = 5 / 1048576
    const first = create()
    expect(first.reconcile()).toBe(true)
    const kept = Object.fromEntries(first.load().items.map(item => [item.file, [item.pin, item.ref, item.bytes]]))
    expect(kept).toEqual({ '常驻.wav': [true, '校对稿', 5], '真声-cmd17.wav': [true, undefined, 5], '新.wav': [undefined, undefined, 5] })
    expect(wavs()).toEqual(['常驻.wav', '新.wav', '真声-cmd17.wav'].sort())
    expect(readFileSync(join(config.dir, '说明.txt'), 'utf8')).toBe('保留')
    const before = readFileSync(index, 'utf8')
    expect(create().reconcile()).toBe(true)
    expect(readFileSync(index, 'utf8')).toBe(before)
  })

  it('removes a leftover at the start when there is no index yet', () => {
    const { bank, logs, orphan, record, wavs } = setup()
    orphan(record())
    expect(bank.reconcile()).toBe(true)
    expect(wavs()).toEqual([])
    expect(bank.load().items).toEqual([])
    expect(logs).toEqual([{ event: 'voicebank.reconciled', missing: 0, stray: 1 }])
  })

  it('stops collecting while a removal fails, and clears the leftover after a restart', () => {
    const { bank, config, create, record, texts, wavs } = setup(1)
    expect(bank.take(record(), { text: '旧' })).toBe(true)
    const old = join(config.dir, bank.load().items[0]!.file)
    const faulty = create({ ...nodeBankFs, remove: path => path === old ? fail('EACCES') : nodeBankFs.remove(path) })
    expect(faulty.take(record(), { text: '新' })).toBe(true)
    expect(texts()).toEqual(['新'])
    expect(existsSync(old)).toBe(true)
    expect(faulty.take(record(), { text: '不能再堆积' })).toBe(false)
    expect(wavs()).toHaveLength(2)
    const restarted = create()
    expect(restarted.reconcile()).toBe(true)
    expect(texts()).toEqual(['新'])
    expect(wavs()).toEqual([restarted.load().items[0]!.file])
    expect(restarted.take(record(), { text: '恢复收录' })).toBe(true)
    expect(texts()).toEqual(['恢复收录'])
  })

  it('does not overwrite an index that cannot be decoded, and removes no sample', () => {
    const { bank, index, put, record, wavs } = setup()
    put('index.json', '{')
    put('常驻.wav', '123')
    expect(bank.reconcile()).toBe(false)
    expect(bank.take(record(), {})).toBe(false)
    expect(readFileSync(index, 'utf8')).toBe('{')
    expect(wavs()).toEqual(['常驻.wav'])
  })

  it('says a bad record once, collects again after the repair, and says it again', () => {
    const { alerts, bank, index, record, texts, wavs } = setup()
    expect(bank.take(record(), { text: '已有录音' })).toBe(true)
    const good = readFileSync(index, 'utf8')
    const items = bank.load().items
    items.push({ file: '目录/坏.wav' }, { file: items[0]!.file })
    const bad = JSON.stringify({ items })
    const before = wavs()
    writeFileSync(index, bad)
    expect(bank.reconcile()).toBe(false)
    for (let turn = 0; turn < 2; turn++) {
      const input = record()
      expect(bank.take(input)).toBe(false)
      expect(existsSync(input)).toBe(false)
    }
    expect(wavs()).toEqual(before)
    expect(readFileSync(index, 'utf8')).toBe(bad)
    expect(alerts).toHaveLength(1)
    for (const detail of ['第 2 条', '目录/坏.wav', index, '修复'])
      expect(alerts[0]).toContain(detail)
    expect(alerts[0]).toContain(`第 2 条记录需要单个 .wav 文件名：目录/坏.wav；第 3 条记录文件名重复：${items[0]!.file}`)
    items[1] = { file: '已修好.wav' }
    writeFileSync(index, JSON.stringify({ items }))
    expect(bank.reconcile()).toBe(false)
    expect(alerts).toHaveLength(1)
    writeFileSync(index, good)
    expect(bank.take(record(), { text: '恢复' })).toBe(true)
    expect(texts()).toEqual(['已有录音', '恢复'].sort())
    writeFileSync(index, bad)
    expect(bank.take(record())).toBe(false)
    expect(alerts).toHaveLength(2)
    expect(alerts[1]).toBe(alerts[0])
  })

  it('does not count an index that cannot be read as a new bank', () => {
    const { alerts, create, index, put, record } = setup()
    put('index.json', '{"items":[]}')
    const faulty = create({ ...nodeBankFs, read: () => fail('EACCES') })
    expect(faulty.take(record(), {})).toBe(false)
    expect(readFileSync(index, 'utf8')).toBe('{"items":[]}')
    expect(alerts[0]).toContain('无法读取索引')
  })
})

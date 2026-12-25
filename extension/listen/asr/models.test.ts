/** The cases of `repair_model_spec.py` with small packages, and the model states of `voice_env_spec.lua`. */
import type { ModelKind, ModelSpec } from './models'

import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { FakeTime } from '../../watch/test-support'
import { createModels, MODELS } from './models'

const sha = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex')

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true })
})

/** A package of the test is JSON: the path of each file and its content. */
function pack(directory: string, files: Record<string, string>): Buffer {
  return Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, text]) => [`${directory}/${name}`, text]))))
}

async function extract(archive: string, into: string): Promise<void> {
  for (const [path, text] of Object.entries(JSON.parse(readFileSync(archive, 'utf8')) as Record<string, string>)) {
    mkdirSync(join(into, path, '..'), { recursive: true })
    writeFileSync(join(into, path), text)
  }
}

/** The keyword and SenseVoice models with their real names and small files. */
function fixtures() {
  const releases = new Map<string, Buffer>()
  const contents = {} as Record<'kws' | 'asr', Record<string, string>>
  const specs = { ...MODELS } as Record<ModelKind, ModelSpec>
  for (const kind of ['kws', 'asr'] as const) {
    const { url, archive, files } = MODELS[kind]
    contents[kind] = Object.fromEntries(files.map(file => [file.name, `${file.name} data`]))
    const data = pack(archive!.directory, contents[kind])
    releases.set(url, data)
    specs[kind] = {
      url,
      archive: { directory: archive!.directory, sha256: sha(data) },
      files: files.map(file => ({ name: file.name, size: contents[kind][file.name]!.length, sha256: sha(contents[kind][file.name]!) })),
    }
  }
  return { releases, contents, specs }
}

function setup() {
  const cache = mkdtempSync(join(tmpdir(), 'natsume-models-'))
  folders.push(cache)
  const { releases, contents, specs } = fixtures()
  const requests: { url: string, range?: string }[] = []
  /** The next download breaks off after this many bytes. */
  const fault: { after?: number } = {}
  const installed: ModelKind[] = []
  const create = (using = specs) => createModels({
    cache,
    time: new FakeTime(),
    log: () => {},
    specs: using,
    extract,
    installed: kind => void installed.push(kind),
    async fetch(url, { headers }) {
      requests.push({ url, range: headers.Range })
      const data = releases.get(url)
      if (!data)
        return { status: 404, body: null }
      const from = Number(/bytes=(\d+)-/.exec(headers.Range ?? '')?.[1] ?? 0)
      const { after } = fault
      fault.after = undefined
      return {
        status: from > 0 ? 206 : 200,
        body: (async function* () {
          if (after !== undefined) {
            yield data.subarray(from, after)
            throw new Error('connection lost')
          }
          yield data.subarray(from)
        })(),
      }
    },
  })
  return { cache, releases, contents, specs, requests, fault, installed, create, models: create() }
}

const read = (folder: string): Record<string, string> =>
  Object.fromEntries(readdirSync(folder).map(name => [name, readFileSync(join(folder, name), 'utf8')]))

const backups = (folder: string): string[] => readdirSync(folder).filter(name => name.startsWith('.没装完-'))

describe('the download of a model', () => {
  it.each(['kws', 'asr'] as const)('repairs %s from its package, keeps what was there, and reuses the package', async (kind) => {
    const { cache, releases, contents, requests, installed, models, specs } = setup()
    const target = models.path(kind)
    mkdirSync(target, { recursive: true })
    writeFileSync(join(target, 'tokens.txt'), contents[kind]['tokens.txt']!)
    await models.download(kind)
    expect(read(target)).toEqual(contents[kind])
    const saved = `${target}.tar.bz2`
    expect(readFileSync(saved)).toEqual(releases.get(specs[kind].url))
    const where = join(cache, kind)
    expect(readdirSync(join(where, backups(where)[0]!, specs[kind].archive!.directory))).toEqual(['tokens.txt'])
    expect(installed).toEqual([kind])

    releases.clear()
    const inode = statSync(target).ino
    await models.download(kind)
    expect(statSync(target).ino).toBe(inode)
    for (const [name, data] of Object.entries(contents[kind])) {
      for (const broken of [data.slice(0, 1), 'x'.repeat(data.length)]) {
        writeFileSync(join(target, name), broken)
        await models.download(kind)
        expect(readFileSync(join(target, name), 'utf8')).toBe(data)
      }
    }
    expect(requests).toHaveLength(1)
  })

  it.each(['kws', 'asr'] as const)('leaves the live folder of %s alone after a broken or wrong download', async (kind) => {
    const { releases, contents, specs, requests, fault, create, models } = setup()
    const { url, archive } = specs[kind]
    const good = releases.get(url)!
    const target = models.path(kind)
    const saved = `${target}.tar.bz2`
    const tokens = join(target, 'tokens.txt')
    mkdirSync(target, { recursive: true })
    writeFileSync(tokens, 'old')

    fault.after = 17
    await expect(models.download(kind)).rejects.toThrow('connection lost')
    expect(readFileSync(`${saved}.part`)).toEqual(good.subarray(0, 17))
    expect(readFileSync(tokens, 'utf8')).toBe('old')

    await models.download(kind)
    expect(requests.at(-1)!.range).toBe('bytes=17-')
    expect(() => statSync(`${saved}.part`)).toThrow()
    expect(readFileSync(tokens, 'utf8')).toBe(contents[kind]['tokens.txt'])

    writeFileSync(tokens, 'damaged')
    writeFileSync(saved, 'bad cached archive')
    releases.set(url, Buffer.from('bad download'))
    await expect(models.download(kind)).rejects.toThrow('SHA-256')
    expect(readFileSync(tokens, 'utf8')).toBe('damaged')

    // The package has the right digest and lacks a weight.
    const incomplete = pack(archive!.directory, { 'tokens.txt': contents[kind]['tokens.txt']! })
    releases.set(url, incomplete)
    const other = create({ ...specs, [kind]: { ...specs[kind], archive: { ...archive!, sha256: sha(incomplete) } } })
    await expect(other.download(kind)).rejects.toThrow('词表或权重')
    expect(readFileSync(tokens, 'utf8')).toBe('damaged')

    releases.set(url, good)
    await models.download(kind)
    expect(readFileSync(tokens, 'utf8')).toBe(contents[kind]['tokens.txt'])
  })

  it('runs only when asked, once at a time, and can be tried again after a failure', async () => {
    const { releases, requests, installed, specs, create } = setup()
    const data = Buffer.from('weights')
    const { url } = specs.whisper
    const models = create({ ...specs, whisper: { url, files: [{ name: 'w.bin', sha256: sha(data) }] } })

    expect(await models.problem('whisper')).toBe('缺 w.bin')
    expect(requests).toHaveLength(0)
    await expect(models.download('whisper')).rejects.toThrow('HTTP 404')
    expect(await models.statusText('whisper')).toBe('Whisper 模型下载失败，请重试')

    releases.set(url, data)
    const first = models.download('whisper')
    expect(models.download('whisper')).toBe(first)
    expect(await models.statusText('whisper')).toBe('正在下载 Whisper 模型')
    await first
    expect(await models.statusText('whisper')).toBe('Whisper 模型已就绪')
    await models.download('whisper')
    expect(requests).toHaveLength(2)
    expect(installed).toEqual(['whisper'])
  })
})

describe('the state of the models', () => {
  it('offers SenseVoice for a missing Whisper only while its model is complete', async () => {
    const { models } = setup()
    expect(await models.statusText('whisper')).toContain('SenseVoice 也不能用')
    await models.download('asr')
    expect(await models.statusText('whisper')).toBe('Whisper 模型未下载，可先使用 SenseVoice')
    expect(await models.statusText('asr')).toBe('SenseVoice 模型可用')
  })

  it.each(['model.int8.onnx', 'tokens.txt'])('is incomplete without %s alone', async (name) => {
    const { models } = setup()
    await models.download('asr')
    rmSync(join(models.path('asr'), name))
    expect(await models.problem('asr')).toBe(`缺 ${name}`)
    expect(await models.statusText('asr')).toBe(`SenseVoice 模型不完整（缺 ${name}）`)
  })

  it('takes its folders and pins from voice-models.json', () => {
    const { cache, models } = setup()
    expect(models.path('asr')).toBe(join(cache, 'asr', MODELS.asr.archive!.directory))
    expect(MODELS.kws.files.map(file => file.name)).toContain('tokens.txt')
  })
})

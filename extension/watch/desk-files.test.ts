/**
 * The watchers of commands, Claude Code, downloads, and screenshots. The cases are those of the Lua specs of
 * `natsume-desktop` (see `docs/hammerspoon-move-batch4.md` of the tag `hammerspoon-last` for the table). All names are made up.
 */
import { appendFileSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it } from 'vitest'

import type { ClaudeEntry, CommandEntry } from './lines'

import { Japanese } from '../voice/ja'
import { screenshotDir } from './folders'
import { Gate, KEEP, queue } from './gate'
import { beatmapLine, beatmapName, claudeStep, duration, isBeatmap, isShot, isTemporary, Lines, newClaude, ocrLine, shellLine } from './lines'
import { createTail, parseClaudeLine, parseCommandLine } from './log-tail'
import { isBundle } from './observers/terminal'
import { at, rig } from './test-support'

const TERMINAL = 'dev.warp.Warp-Stable'
const DL = '/home/user/Downloads'
const DESKTOP = '/home/user/Desktop'
const SHOT = `${DESKTOP}/Screenshot 1.png`

const command = (cmd: string, seconds: number, code = 0, extra: Partial<CommandEntry> = {}): CommandEntry =>
  ({ cmd, seconds, code, hasArgs: false, app: TERMINAL, ...extra })
const claude = (ev: ClaudeEntry['ev'], session: string, extra: Partial<ClaudeEntry> = {}): ClaudeEntry =>
  ({ ev, session, project: 'demo', app: TERMINAL, ...extra })

describe('the word for a command', () => {
  const text = (entry: CommandEntry) => shellLine(entry, 30).text

  it('says success and failure', () => {
    expect(text(command('npm run build', 134))).toBe('跑完了：npm，2 分 14 秒。')
    expect(text(command('pytest tests/unit', 40, 1))).toBe('pytest 没过，退出码 1。')
  })

  it('says nothing for a short one, Ctrl-C, one that stays open, or an interactive one', () => {
    expect(text(command('make', 29))).toBeUndefined()
    expect(text(command('sleep 100', 100, 130))).toBeUndefined()
    for (const name of ['vim a.txt', 'ssh box', 'claude', 'less log', 'tmux', '/usr/bin/top'])
      expect(text(command(name, 999)), name).toBeUndefined()
    expect(text(command('python', 999))).toBeUndefined()
    expect(text(command('python', 75, 0, { hasArgs: true }))).toBe('跑完了：python，1 分 15 秒。')
  })
})

describe('the steps of Claude Code', () => {
  const lines = new Lines()
  const step = (state: ReturnType<typeof newClaude>, entry: ClaudeEntry, now: number, front = false, wait = true, minSeconds = 60) =>
    claudeStep(state, entry, { now, front, wait, minSeconds })

  it('says that it waits only when you do not look, once in 30 seconds for a session', () => {
    const state = newClaude()
    const first = step(state, claude('wait', 's1', { project: 'demo' }), 100)
    expect(first.kind === 'wait' && lines.claudeWait(first.project)).toBe('Claude 在等你点头：demo。')
    expect(step(state, claude('wait', 's1'), 120).kind).toBe('none')
    expect(step(state, claude('wait', 's1'), 131).kind).toBe('wait')
    expect(step(state, claude('wait', 's2'), 200, true).kind).toBe('none')
    expect(step(state, claude('wait', 's3'), 200, false, false).kind).toBe('none')
  })

  it('counts a turn from its start, and leaves a short one and one that you watched', () => {
    const state = newClaude()
    step(state, claude('start', 's1', { t: 1000 }), 1000)
    const done = step(state, claude('done', 's1', { t: 1192 }), 1192)
    expect(done.kind === 'done' && lines.claudeDoneMany([done])).toBe('Claude 做完了：demo，3 分 12 秒。')
    step(state, claude('start', 's2', { t: 0 }), 0)
    expect(step(state, claude('done', 's2', { t: 30 }), 30).kind).toBe('none')
    step(state, claude('start', 's3', { t: 0 }), 0)
    expect(step(state, claude('done', 's3', { t: 300 }), 300, true).kind).toBe('none')
    const unknown = step(state, claude('done', 'old', { project: 'x', t: 5 }), 5)
    expect(unknown.kind === 'done' && lines.claudeDoneMany([unknown])).toBe('Claude 做完了：x。')
    expect(step(state, claude('done', 's9', { t: 5 }), 5, false, true, 0).kind).toBe('none')
  })

  it('puts several that end together into one sentence', () => {
    const one = { project: '', seconds: undefined, app: '' }
    expect(lines.claudeDoneMany([one, one])).toBe('两个 Claude 都做完了。')
    expect(lines.claudeDoneMany([one, one, one])).toBe('三个 Claude 都做完了。')
  })

  it('does not count the question that waits for you in the lines of the hour', () => {
    const gate = new Gate(0)
    expect(gate.check('claudeWait', 1, {}).ok).toBe(true)
    expect(gate.check('claudeDone', 1, {}).ok).toBe(false)
  })
})

describe('the names of downloads and screenshots', () => {
  it('leaves temporary files out', () => {
    for (const name of ['Unconfirmed 371172.crdownload', 'a.dmg.download', 'b.zip.part', 'c.tmp', '.DS_Store'])
      expect(isTemporary(name), name).toBe(true)
    expect(isTemporary('Demo-1.0.dmg')).toBe(false)
  })

  it('says one by its name, and several in one sentence', () => {
    const lines = new Lines()
    expect(lines.downloads(['Demo-1.0.dmg'])).toBe('下好了：Demo-1.0.dmg。点我一下在访达里打开。')
    expect(lines.downloads(['a', 'b', 'c'])).toBe('下好了 3 个。点我一下在访达里打开。')
  })

  it('knows a screenshot, and not a recording or a hidden file', () => {
    expect(isShot('截屏2026-11-02 14.35.10.png')).toBe(true)
    expect(isShot('Screenshot 2026-11-02 at 14.35.10.png')).toBe(true)
    expect(isShot('屏幕录制2026-11-02 14.35.10.mov')).toBe(false)
    expect(isShot('.截屏2026-11-02 14.35.10.png')).toBe(false)
    expect(isShot('照片.png')).toBe(false)
    expect(ocrLine(128)).toBe('认出 128 个字，复制好了。')
    expect(ocrLine(0)).toBe('没认出字。')
    expect(duration(3900)).toBe('1 小时 5 分')
  })

  it('takes the name of a song out of the file of a map', () => {
    expect(isBeatmap('/home/user/Downloads/123 a - b.osz')).toBe(true)
    expect(isBeatmap('A.OSZ')).toBe(true)
    expect(isBeatmap('a.osk')).toBe(false)
    expect(isBeatmap('a.osz.crdownload')).toBe(false)
    expect(beatmapName('/home/user/Downloads/100 some band - Long Title, Part Two.osz')).toBe('Long Title, Part Two')
    expect(beatmapName('100 some band - Short [no video].osz')).toBe('Short')
    expect(beatmapName('2-04._10th_symphony_demo (1).osz')).toBe('2-04. 10th symphony demo')
    expect(beatmapLine(['/d/1 a - Example Song.osz'])).toBe('新图：Example Song。')
    expect(beatmapLine(['a.osz', 'b.osz', 'c.osz'])).toBe('新图 3 张。')
  })

  it('keeps a map that came during a game', () => {
    expect(KEEP.osz).toBe(600)
    expect(queue([], { kind: 'osz', at: 0 })).toBe(true)
  })

  it('looks in the folder of the system for screenshots only when it is another one', () => {
    expect(screenshotDir(undefined, '/home/user', DESKTOP)).toBeUndefined()
    expect(screenshotDir(`${DESKTOP}/\n`, '/home/user', DESKTOP)).toBeUndefined()
    expect(screenshotDir('~/Pictures/shots\n', '/home/user', DESKTOP)).toBe('/home/user/Pictures/shots')
  })

  // The voice sends the Japanese of a line to a service. A line with a name in it has none, so it stays a bubble.
  it('has no Japanese for a line with the name of a file, a command, a project, or a song', () => {
    const japanese = new Japanese()
    const lines = new Lines()
    for (const text of [
      lines.downloads(['report.pdf'])!,
      shellLine(command('npm test', 40), 30).text!,
      shellLine(command('npm test', 40, 1), 30).text!,
      lines.claudeWait('demo')!,
      lines.claudeDone('demo', 75)!,
      lines.claudeDone('demo', undefined)!,
      beatmapLine(['1 a - Example Song.osz']),
    ])
      expect(japanese.say(text), text).toBeUndefined()
  })
})

describe('the logs of the hooks', () => {
  let dir: string | undefined
  const temp = () => dir = mkdtempSync(join(tmpdir(), 'natsume-log-'))
  afterEach(() => {
    if (dir)
      rmSync(dir, { recursive: true, force: true })
    dir = undefined
  })

  it('reads only what was added, a whole line at a time', () => {
    const path = join(temp(), 'cmd.log')
    writeFileSync(path, 'old\n')
    const seen: string[] = []
    const read = createTail(path, line => seen.push(line))
    read()
    appendFileSync(path, 'one\ntw')
    read()
    appendFileSync(path, 'o\n')
    read()
    writeFileSync(path, 'new\n')
    read()
    expect(seen).toEqual(['one', 'two', 'new'])
  })

  it('empties a file over the limit after it is read', () => {
    const path = join(temp(), 'claude.log')
    const seen: string[] = []
    const read = createTail(path, line => seen.push(line), 8)
    writeFileSync(path, '1234567890\n')
    read()
    expect(seen).toEqual(['1234567890'])
    expect(statSync(path).size).toBe(0)
  })

  it('takes only the fields that it knows', () => {
    expect(parseCommandLine('{"cmd":"make","hasArgs":true,"secs":75,"code":2,"app":"com.apple.Terminal","t":1}'))
      .toEqual({ cmd: 'make', hasArgs: true, seconds: 75, code: 2, app: 'com.apple.Terminal' })
    expect(parseClaudeLine('{"t":5,"ev":"done","type":"","session":"ab","project":"demo","app":""}'))
      .toEqual({ t: 5, ev: 'done', session: 'ab', project: 'demo', app: '' })
    for (const bad of ['', 'x', '[1]', 'null'])
      expect(parseCommandLine(bad), bad).toBeUndefined()
    expect(parseClaudeLine('{"ev":"other"}')).toBeUndefined()
    expect(isBundle('com.apple.Terminal')).toBe(true)
    expect(isBundle('-n')).toBe(false)
    expect(isBundle('')).toBe(false)
  })
})

describe('the watcher of commands', () => {
  const start = () => {
    const t = rig({ items: ['shell'] })
    const run = (entry: CommandEntry) => t.sense({ kind: 'command', entry })
    return { t, run }
  }

  it('says it when you are elsewhere, without Hammerspoon, and only once', () => {
    const { t, run } = start()
    t.sense({ kind: 'front', bundle: 'com.apple.finder' })
    run(command('npm run build', 134))
    t.pass(20)
    expect(t.said()).toMatchObject([{ kind: 'shell', pose: 'giggle', text: '跑完了：npm，2 分 14 秒。', voiced: false }])
  })

  it('says nothing while you are at that terminal', () => {
    const { t, run } = start()
    t.sense({ kind: 'front', bundle: TERMINAL })
    run(command('make', 40))
    run(command('make', 40, 0, { app: 'WarpTerminal' }))
    // A line that names no terminal: any terminal counts.
    run(command('make', 40, 0, { app: '' }))
    expect(t.said()).toEqual([])
    run(command('make', 40, 0, { app: 'com.apple.Terminal' }))
    expect(t.texts()).toEqual(['跑完了：make，40 秒。'])
  })

  it('is off with 0 seconds', () => {
    const { t, run } = start()
    t.handle({ v: 1, type: 'desk.config', config: { shellSeconds: 0 } })
    run(command('make', 999))
    expect(t.said()).toEqual([])
  })

  it('drops a line while the screen is locked, and speaks again after the wake', () => {
    const { t, run } = start()
    t.system('suspend')
    run(command('make', 40))
    t.system('unlock')
    run(command('cargo build', 40))
    expect(t.texts()).toEqual(['跑完了：cargo，40 秒。'])
  })
})

describe('the watcher of Claude Code', () => {
  const start = () => {
    const t = rig({ items: ['claude'] })
    const line = (entry: ClaudeEntry) => t.sense({ kind: 'claude', entry })
    t.sense({ kind: 'front', bundle: 'com.apple.finder' })
    return { t, line }
  }

  it('brings the application back at a click after it asks', () => {
    const { t, line } = start()
    line(claude('wait', 's1'))
    expect(t.said()).toMatchObject([{ kind: 'claudeWait', pose: 'akimbo' }])
    t.click()
    t.click()
    expect(t.mac.opened).toEqual([['-b', TERMINAL]])
  })

  it('waits a moment for others that end, then says one sentence', () => {
    const { t, line } = start()
    for (const session of ['s1', 's2']) {
      line(claude('start', session, { t: at(9) }))
      line(claude('done', session, { t: at(9, 5) }))
    }
    t.pass(2)
    expect(t.said()).toEqual([])
    t.pass(2)
    expect(t.texts()).toEqual(['两个 Claude 都做完了。'])
  })
})

describe('the watcher of downloads and screenshots', () => {
  interface Initial { downloads?: Record<string, number>, shot?: boolean }

  function start(initial: Initial = {}) {
    const t = rig({ items: ['files'] })
    const put = (path: string, size: number, fresh?: boolean, fill?: string) => t.files.put(path, size, t.time.now(), fresh, fill)
    for (const [name, size] of Object.entries(initial.downloads ?? {}))
      put(`${DL}/${name}`, size, true)
    if (initial.shot)
      put(SHOT, 5, true)
    const list = (dir: string) => [...t.files.map.keys()].filter(path => path.startsWith(`${dir}/`)).map(path => path.slice(dir.length + 1))
    t.sense({ kind: 'folders', folders: { downloads: DL, shots: [DESKTOP], listings: [{ dir: DL, names: list(DL) }, { dir: DESKTOP, names: list(DESKTOP) }] } })
    const touch = (path: string) => t.sense({ kind: 'file', dir: path.slice(0, path.lastIndexOf('/')), name: path.slice(path.lastIndexOf('/') + 1) })
    return {
      t,
      touch,
      write(name: string, size: number, fresh?: boolean, fill?: string) {
        put(`${DL}/${name}`, size, fresh, fill)
        touch(`${DL}/${name}`)
      },
      shoot() {
        put(SHOT, 5, true)
        touch(SHOT)
      },
      remove(path: string) {
        t.files.map.delete(path)
        touch(path)
      },
      retime(name: string, by: number) {
        t.files.map.get(`${DL}/${name}`)!.mtime += by
        touch(`${DL}/${name}`)
      },
      wait: (seconds: number) => t.pass(seconds),
      downloads: () => t.said().filter(line => line.kind === 'download').length,
    }
  }

  it('says a screenshot once for repeated events, and again for a new one after it was deleted', () => {
    const w = start()
    w.shoot()
    w.touch(SHOT)
    w.wait(1)
    expect(w.t.said().map(line => line.kind)).toEqual(['shot'])
    expect(w.t.acts()).toEqual(['screenshot'])
    w.remove(SHOT)
    w.wait(70)
    w.shoot()
    w.wait(1)
    expect(w.t.said().map(line => line.kind)).toEqual(['shot', 'shot'])
  })

  it('is silent for a screenshot that is there at the start, and says the one that takes its path', () => {
    const w = start({ shot: true })
    w.touch(SHOT)
    w.wait(1)
    expect(w.t.said()).toEqual([])
    w.shoot()
    w.wait(1)
    expect(w.t.said().map(line => line.kind)).toEqual(['shot'])
  })

  it('says a file that was deleted and downloaded again two times', () => {
    const w = start()
    w.write('报告.pdf', 100)
    w.wait(15)
    expect(w.downloads()).toBe(1)
    w.remove(`${DL}/报告.pdf`)
    w.wait(2)
    w.write('报告.pdf', 120)
    w.wait(15)
    expect(w.downloads()).toBe(2)
  })

  it('says again when another file takes the same path', () => {
    const w = start()
    w.write('a.zip', 100)
    w.wait(15)
    w.write('a.zip', 200, true)
    w.wait(15)
    expect(w.downloads()).toBe(2)
  })

  it('says a file that is written in parts once', () => {
    const w = start()
    for (const size of [10, 20, 30]) {
      w.write('big.dmg', size)
      w.wait(1)
    }
    w.write('big.dmg', 40)
    w.wait(15)
    expect(w.downloads()).toBe(1)
    w.touch(`${DL}/big.dmg`)
    w.wait(15)
    expect(w.downloads()).toBe(1)
  })

  it('counts a file once that stopped for a moment before its line was said', () => {
    const w = start()
    w.write('slow.zip', 10)
    w.wait(4)
    w.write('slow.zip', 20)
    w.wait(15)
    expect(w.downloads()).toBe(1)
    expect(w.t.texts().at(-1)).toContain('slow.zip')
  })

  it('does not take a changed time of birth for a new file', () => {
    const w = start()
    w.write('back.zip', 100)
    w.wait(15)
    w.t.files.map.get(`${DL}/back.zip`)!.born -= 86_400
    w.touch(`${DL}/back.zip`)
    w.wait(15)
    expect(w.downloads()).toBe(1)
  })

  it('says a file that was written over in place once it rests again', () => {
    const w = start()
    w.write('same.zip', 100)
    w.wait(15)
    w.write('same.zip', 10)
    w.wait(1)
    expect(w.downloads()).toBe(1)
    w.write('same.zip', 250)
    w.wait(15)
    expect(w.downloads()).toBe(2)
    // The same size and other bytes.
    w.write('same.zip', 250, false, 'c')
    w.wait(15)
    expect(w.downloads()).toBe(3)
  })

  it('says nothing when only the time of a file changed', () => {
    const w = start({ downloads: { 'there.pdf': 70 } })
    w.write('new.pdf', 80)
    w.wait(15)
    expect(w.downloads()).toBe(1)
    w.retime('new.pdf', -86_400)
    w.wait(15)
    w.retime('new.pdf', 3600)
    w.wait(15)
    w.retime('there.pdf', -86_400)
    w.wait(15)
    expect(w.downloads()).toBe(1)
  })

  it('says an overwrite of the same length with other bytes, and not the time after it', () => {
    const w = start()
    w.write('equal.bin', 64)
    w.wait(15)
    w.write('equal.bin', 64, false, 'z')
    w.wait(15)
    expect(w.downloads()).toBe(2)
    w.retime('equal.bin', -60)
    w.wait(15)
    expect(w.downloads()).toBe(2)
  })

  it('takes a save of an editor that makes a new file at the same path for a new one', () => {
    const w = start({ downloads: { 'note.md': 30 } })
    w.write('note.md', 31, true)
    w.wait(15)
    expect(w.downloads()).toBe(1)
  })

  it('says nothing for a file that was deleted before it was complete', () => {
    const w = start()
    w.write('x.iso', 10)
    w.wait(1)
    w.remove(`${DL}/x.iso`)
    w.wait(15)
    expect(w.downloads()).toBe(0)
    w.write('x.iso', 50)
    w.wait(15)
    expect(w.downloads()).toBe(1)
  })

  it('does not take a file that is there at the start when it is touched, and takes a new one at its path', () => {
    const w = start({ downloads: { 'old.txt': 5 } })
    w.touch(`${DL}/old.txt`)
    w.wait(15)
    expect(w.downloads()).toBe(0)
    w.write('old.txt', 8, true)
    w.wait(15)
    expect(w.downloads()).toBe(1)
  })

  it('has no timer of its own while no file is on its way', () => {
    const w = start()
    const idle = w.t.time.pending
    w.write('a.zip', 10)
    expect(w.t.time.pending).toBe(idle + 1)
    w.wait(20)
    expect(w.t.time.pending).toBe(idle)
  })

  it('shows the last one in Finder at a click', () => {
    const w = start()
    w.write('a.zip', 10)
    w.write('b.zip', 10)
    w.wait(15)
    expect(w.t.texts()).toEqual(['下好了 2 个。点我一下在访达里打开。'])
    w.t.click()
    expect(w.t.mac.opened).toEqual([['-R', `${DL}/b.zip`]])
  })

  it('says a map of osu! first, imports it at a click, and then says the other download', () => {
    const w = start()
    w.write('1 a - Example Song.osz', 10)
    w.write('b.zip', 10)
    w.wait(11)
    expect(w.t.texts()).toEqual(['新图：Example Song。'])
    w.t.click()
    expect(w.t.mac.opened).toEqual([['-b', 'sh.ppy.osu.lazer', `${DL}/1 a - Example Song.osz`]])
    w.wait(8)
    expect(w.t.texts().at(-1)).toBe('下好了：b.zip。点我一下在访达里打开。')
  })

  it('reads a screenshot at a click, and says how many characters', async () => {
    const w = start()
    w.shoot()
    w.wait(1)
    w.t.click()
    await new Promise(resolve => setImmediate(resolve))
    expect(w.t.mac.read).toEqual([SHOT])
    expect(w.t.said().at(-1)).toMatchObject({ kind: 'ocr', pose: 'copied', text: '认出 12 个字，复制好了。', voiced: true })
  })

  it('is off by its settings', () => {
    const w = start()
    w.t.handle({ v: 1, type: 'desk.config', config: { downloads: false, shots: false } })
    w.write('a.zip', 10)
    w.shoot()
    w.wait(15)
    expect(w.t.said()).toEqual([])
    expect(w.t.acts()).toEqual([])
  })

  it('is said to run only after the folders are listed', () => {
    const t = rig({ items: ['files'] })
    expect(t.of('desk.running').at(-1)).toMatchObject({ items: [] })
    t.sense({ kind: 'folders', folders: { downloads: DL, shots: [DESKTOP], listings: [] } })
    expect(t.of('desk.running').at(-1)).toMatchObject({ items: ['files'] })
  })
})

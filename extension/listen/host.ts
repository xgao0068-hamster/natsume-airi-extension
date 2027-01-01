/**
 * Listening, put together: the right ⌥ key, the microphone, the name call, recognition, the rules,
 * dictation, and the voiceprint, around what the computer gives (`ListenSystem`).
 *
 * One program owns the key and the microphone. They are used only while the main layer says that the
 * extension has `listen` (`listen.active`), and this process can do all of it: the helpers are built, the
 * models are on disk, and the microphone and Input Monitoring are permitted. When a helper ends three times,
 * or the main layer no longer answers, they are let go of, and Hammerspoon takes them back.
 *
 * The log never has words, a title, a device name, or an application name.
 */
import type { RunHelper } from '../watch/agenda'
import type { Helper } from '../watch/helpers'
import type { Scheduler } from '../watch/say'
import type { Fetch } from './asr/models'
import type { Spawn } from './asr/process'
import type { AudioFiles } from './asr/recognizer'
import type { OpenSocket } from './asr/soniox'
import type { Engine } from './asr/types'
import type { BankFs } from './asr/voicebank'
import type { ClientDeps } from './deepseek'
import type { SpawnRecorder } from './mic'
import type { ListenInbound, ListenOutbound } from './messages'
import type { Run } from './permissions'
import type { TipHelper } from './tip-helper'
import type { TypingDesk } from './dictation'
import type { VocabularyFiles } from './vocabulary'
import type { VoiceprintDeps, VoiceprintFiles } from './voiceprint'
import type { MediaOutcome } from './media'
import type { OutputVolume } from './wake-call'

import { join } from 'node:path'

import phrasesFile from '../../hammerspoon/plugins/natsume-listen/command-phrases.json'

import { createPool } from './asr/pool'
import { nativeSenseVoice, nativeWhisper } from './asr/engines'
import { HelperError } from './asr/helper'
import { createModels } from './asr/models'
import { createRecognizer } from './asr/recognizer'
import { createVoiceBank } from './asr/voicebank'
import { createDeepSeekClient, createPicker } from './deepseek'
import { Dictation, RESTORE_SECONDS } from './dictation'
import { createEars } from './ears'
import { Hearer } from './hear'
import { listenConfigs } from './host-config'
import { parseTalkLine, TALK_ON } from './key-line'
import { createKeywordModel } from './keyword-model'
import { PendingPanel } from './pending'
import { listenPermitted, ListenPermissions } from './permissions'
import { Phrases } from './phrases'
import { Pinyin } from './pinyin'
import { recognition } from './recognition-adapter'
import { createReminderService } from './reminders-service'
import { createRules } from './rules'
import { TalkKey } from './talk-key'
import { talkMicrophone } from './talk-mic'
import { createTipHelper } from './tip-helper'
import { TalkingTip } from './tip'
import { Turn } from './turn'
import { Vocabulary } from './vocabulary'
import { voiceprintPaths } from './voiceprint'
import { createWakeSplit } from './wake-word'

/** Without an answer of the main layer for this long, the key and the microphone are let go of. */
export const ALIVE_SECONDS = 4
/** While it cannot listen, it looks again this often: you may have permitted it in System Settings. */
export const POLL_SECONDS = 10
/** A recognition program that ended this often in a row gives `listen` back. */
export const ENGINE_EXITS = 3

export interface HelperPaths {
  /** `natsume-speech`. */
  speech: string
  whisper: string
  tip: string
  keys: string
  permission: string
  sense: string
}

export interface ListenSystem {
  time: Scheduler
  date: () => Date
  send: (message: ListenOutbound) => void
  home: string
  helpers: HelperPaths
  exists: (path: string) => boolean
  mkdir: (dir: string) => void
  remove: (path: string) => void
  run: Run
  spawnRecorder: SpawnRecorder
  spawnKeys: (line: (line: string) => void, gaveUp: () => void) => Helper
  spawnTip: (line: (line: string) => void, gaveUp: () => void) => Helper
  /** Whether a meeting application runs, at once and at each change. Returns how to stop. */
  watchMeetingApp: (on: (open: boolean) => void, gaveUp: () => void) => () => void
  /** For the recognition programs. */
  spawn: Spawn
  openSocket: OpenSocket
  /** DeepSeek, through the proxy of the system. */
  fetch: ClientDeps['fetch']
  modelFetch?: Fetch
  /** A key of the login keychain. */
  readKey: (service: string) => Promise<string | undefined>
  files: VocabularyFiles
  audioFiles: AudioFiles
  bankFs?: BankFs
  voiceFiles: VoiceprintFiles
  embed: VoiceprintDeps['embed']
  download: VoiceprintDeps['download']
  currentDevice: VoiceprintDeps['currentDevice']
  output: OutputVolume
  /** `/usr/bin/open` with these arguments. */
  open: (args: string[]) => Promise<boolean>
  runShortcut: (name: string) => Promise<boolean>
  /** Play, pause, next, or previous for what plays now (`media-control.js`). */
  media: (command: string) => Promise<MediaOutcome>
  eventsHelper: RunHelper
  /** Calls `changed` after a change of the file. Returns how to stop. */
  watchFile: (path: string, changed: () => void) => () => void
  /** The keyword model, when complete. Only for tests. */
  keywordModel?: () => string | undefined
  /** Only for tests. */
  models?: ReturnType<typeof createModels>
}

type Page = Record<string, unknown>

export function startHost(system: ListenSystem) {
  const cache = join(system.home, 'Library', 'Caches', 'zhimo-natsume')
  const support = join(system.home, 'Library', 'Application Support', 'zhimo-natsume')
  const primedMark = join(support, 'whisper-primed')
  let config = listenConfigs({}, cache)

  /** The main layer says that the extension has `listen`. */
  let wanted = false
  let running = false
  let broken: string | undefined
  let modelProblem: string | undefined = '正在查模型'
  let vocabularyLoaded = false
  let reduceMotion = false
  let facts = { meeting: false, locked: false }
  let speakingUntil = 0
  let disposed = false
  /** The voice page asked at least once: its rows are kept up to date. */
  let pageOpen = false
  let pageError: string | undefined
  let lastState = ''
  let lastBusy = ''
  let built = false
  let tipHelper: TipHelper | undefined
  let keys: Helper | undefined
  let stopMeetingApp: (() => void) | undefined
  let stopWatchFiles: (() => void) | undefined
  let stopPoll: (() => void) | undefined
  let stopAlive: (() => void) | undefined
  let checking: Promise<void> | undefined

  const send = (message: ListenOutbound): void => system.send(message)

  const log = (event: string, fields: Record<string, unknown> = {}): void => {
    const safe: Record<string, boolean | number | string> = {}
    for (const [key, value] of Object.entries(fields)) {
      // A path or the detail of a helper can name a file of yours.
      if (key === 'path' || key === 'detail')
        continue
      if (typeof value === 'boolean' || typeof value === 'number')
        safe[key] = value
      else if (typeof value === 'string')
        safe[key] = value.replaceAll(system.home, '~').slice(0, 64)
    }
    send({ v: 1, type: 'listen.log', event: event.slice(0, 64), fields: safe })
  }

  /** After each timer of a part, what you are told about may have changed. */
  const time: Scheduler = {
    now: () => system.time.now(),
    after: (seconds, callback) => system.time.after(seconds, () => {
      callback()
      report()
    }),
  }

  const quiet = (holdSeconds?: number): void =>
    send({ v: 1, type: 'listen.quiet', ...(holdSeconds === undefined ? {} : { holdMs: Math.max(0, Math.min(600_000, Math.round(holdSeconds * 1000))) }) })

  // ---- words ------------------------------------------------------------

  const pinyin = new Pinyin()
  const vocabularyOptions = {
    files: system.files,
    path: '',
    seedPath: '',
    privatePath: undefined as string | undefined,
    pinyin,
    log: (event: string) => log(event),
  }
  const vocabulary = new Vocabulary(vocabularyOptions)
  const phrases = new Phrases(event => log(event))
  phrases.load(JSON.stringify(phrasesFile))
  const split = createWakeSplit({ vocabulary, phrases, pinyin, fuzz: () => config.listen.wakeFuzz })
  const judge = createRules({ vocabulary, phrases, splitWakeWord: split, shortcutFuzz: () => config.listen.shortcutFuzz })

  function loadPinyin(): void {
    const text = system.files.read(join(cache, '拼音字表.json'))
    if (text === undefined)
      return
    try {
      const table = JSON.parse(text) as unknown
      if (typeof table === 'object' && table !== null && !Array.isArray(table))
        pinyin.setTable(table as Record<string, string>)
    }
    catch {
      // Without the table, only the characters are compared.
    }
  }

  function loadVocabulary(): void {
    vocabularyLoaded = vocabulary.load() || vocabularyLoaded
    if (built)
      ears.wake.vocabularyChanged()
  }

  function setFiles(files: { vocabulary: string, private?: string }): void {
    if (vocabulary.path === files.vocabulary && vocabularyOptions.privatePath === files.private && vocabularyLoaded)
      return
    stopWatchFiles?.()
    vocabulary.path = files.vocabulary
    vocabularyOptions.privatePath = files.private
    vocabularyLoaded = false
    loadPinyin()
    loadVocabulary()
    const changed = (): void => {
      loadVocabulary()
      update()
    }
    const stops = [files.vocabulary, ...(files.private ? [files.private] : [])].map(path => system.watchFile(path, changed))
    stopWatchFiles = () => stops.forEach(stop => stop())
  }

  // ---- turn, tips, commands ----------------------------------------------

  const turn = new Turn({
    time,
    log,
    maxSeconds: () => config.listen.turnMax,
    sink: {
      turn: (event, payload) => {
        const ear = typeof payload === 'object' && payload !== null && (payload as { ear?: unknown }).ear === true
        send({ v: 1, type: 'listen.turn', name: event, ...(ear ? { ear } : {}) })
        report()
      },
      react: (kind, line, options) => {
        send({ v: 1, type: 'listen.react', kind, ...(line === undefined ? {} : { text: line }), ...(options?.feedback === undefined ? {} : { feedback: options.feedback }) })
        report()
      },
    },
  })

  const tip = new TalkingTip({ send: command => tipHelper?.send(command), time, config: () => config.talk })
  const callTip = {
    listening: (text: string) => tip.show('listen', text),
    live: (final: string, pending: string) => tip.live(final, pending),
    thinking: (text: string) => tip.show('think', text),
    note: (text: string, seconds: number) => tip.show('note', text, seconds),
    done: (text: string, seconds: number) => tip.show('done', text, seconds),
    hide: () => tip.hide(),
  }

  const helperNow = (): TipHelper => {
    if (!tipHelper)
      throw new Error('helper-gone')
    return tipHelper
  }
  const desk: TypingDesk = {
    target: async () => helperNow().desk.target(),
    same: async target => helperNow().desk.same(target),
    count: async () => helperNow().desk.count(),
    save: async () => helperNow().desk.save(),
    write: async (text, expected, snapshot) => helperNow().desk.write(text, expected, snapshot),
    restore: async snapshot => helperNow().desk.restore(snapshot),
    drop: async snapshot => helperNow().desk.drop(snapshot),
    paste: async target => helperNow().desk.paste(target),
  }
  const pending = new PendingPanel({
    view: {
      measure: async chars => helperNow().view.measure(chars),
      draw: drawing => tipHelper?.view.draw(drawing),
      close: fade => tipHelper?.view.close(fade),
    },
    time,
    config: () => config.talk,
    copy: async (text, panel, expires) => helperNow().copy(text, panel, expires),
    log,
  })
  const dictation = new Dictation({ desk, time, tip, pending, log })

  const reminders = createReminderService({
    run: system.eventsHelper,
    log,
    now: system.date,
    config: () => config.reminders,
    calendarChanged: () => send({ v: 1, type: 'listen.calendar' }),
    openSettings: pane => void system.open([pane]).catch(() => false),
  })
  const picker = createPicker({
    client: createDeepSeekClient({ fetch: system.fetch, readKey: () => system.readKey('deepseek-api'), time }),
    time,
    settings: () => config.listen.deepseek,
    skills: () => reminders.skills,
    reminderLists: () => reminders.service.lists(),
  })

  const hearer = new Hearer({
    judge,
    phrases,
    turn,
    tip,
    time,
    log,
    config: () => config.listen,
    reduceMotion: () => reduceMotion,
    skills: () => reminders.skills,
    pick: picker.pick,
    command: command => send({ v: 1, type: 'listen.command', command: command.slice(0, 64) }),
    openApp: (name, done) => void system.open(['-a', name]).then(done, () => done(false)),
    media: (command, done) => void system.media(command).then(done, () => done('failed')),
    alias: name => vocabulary.alias(name),
    openUrl: url => void system.open(['--', url]),
    openFile: path => void system.open(['--', path]),
    runShortcut: (name, done) => void system.runShortcut(name).then(done, () => done(false)),
    reload: () => send({ v: 1, type: 'listen.reload' }),
    reminders: () => reminders.service,
    home: system.home,
  })

  // ---- recognition ------------------------------------------------------

  const models = system.models ?? createModels({
    cache,
    time,
    log,
    fetch: system.modelFetch,
    installed: (kind) => {
      // The first start compiles the Metal shaders: it must not be the first sentence.
      if (kind === 'whisper')
        void prime()
    },
  })

  /** An engine that counts how often its program ended. */
  function watched(engine: Engine): Engine {
    let exits = 0
    const ended = (): void => {
      exits += 1
      if (exits >= ENGINE_EXITS)
        giveUp('识别小程序连着退出三次')
    }
    return {
      id: engine.id,
      mib: engine.mib,
      get loaded() {
        return engine.loaded
      },
      missing: () => engine.missing(),
      warm: () => engine.warm().catch((error: unknown) => {
        if (error instanceof HelperError && error.reason === 'exit')
          ended()
        throw error
      }),
      recognize: async (path, options) => {
        const heard = await engine.recognize(path, options)
        if (heard.detail === 'exit')
          ended()
        else if (heard.error === undefined)
          exits = 0
        return heard
      },
      unload: () => engine.unload(),
    }
  }

  const pool = createPool({ time, log })
  const senseVoice = watched(nativeSenseVoice({
    spawn: system.spawn,
    time,
    program: system.helpers.speech,
    modelDir: () => models.path('asr'),
    language: () => config.recognition.svLang,
    check: () => models.problem('asr'),
  }))
  const whisper = watched(nativeWhisper({
    spawn: system.spawn,
    time,
    program: system.helpers.whisper,
    model: () => models.path('whisper'),
    check: () => models.problem('whisper'),
  }))
  const bank = createVoiceBank({
    config: () => config.bank,
    now: () => system.time.now(),
    alert: text => tip.show('note', text, 6),
    log,
    ...(system.bankFs ? { fs: system.bankFs } : {}),
  })
  const engines = createRecognizer({
    config: () => config.recognition,
    time,
    log,
    pool,
    whisper,
    senseVoice,
    openSocket: system.openSocket,
    readKey: () => system.readKey('soniox-api'),
    files: system.audioFiles,
    wakeWords: () => vocabulary.wakeWords(),
  })
  const recognizer = recognition(engines)

  async function prime(): Promise<void> {
    if (await engines.prime().catch(() => false)) {
      try {
        system.mkdir(support)
        system.files.write(primedMark, '1\n')
      }
      catch {
        // It is loaded once more the next time.
      }
    }
  }

  // ---- microphone, name call, voiceprint ----------------------------------

  const keywordModel = system.keywordModel ?? createKeywordModel(join(cache, 'kws'))
  const paths = voiceprintPaths(system.home)
  const permissions = new ListenPermissions({ run: system.run, helper: system.helpers.permission, changed: () => {} })

  const ears = createEars({
    time,
    log,
    config: () => config.wake,
    split,
    hearer,
    turn,
    recognizer,
    bank,
    output: system.output,
    stopVoice: () => quiet(),
    keyDown: () => talk.busy(),
    remove: system.remove,
    words: () => vocabulary.wakeWords(),
    modelDir: keywordModel,
    speaking: grace => speakingUntil > 0 && system.time.now() < speakingUntil + grace,
    files: system.voiceFiles,
    paths,
    currentDevice: system.currentDevice,
    embed: system.embed,
    download: system.download,
    blocked: () => {
      if (!system.exists(system.helpers.speech))
        return '录音小程序没编出来'
      if (permissions.current()?.microphone !== 'granted')
        return '麦克风还没授权'
      return running ? undefined : '听你说话还没交给扩展'
    },
    now: system.date,
    spawn: system.spawnRecorder,
    tip: callTip,
    holdVoice: seconds => quiet(seconds),
    speakingLeft: () => Math.max(0, speakingUntil - system.time.now()),
    dir: join(cache, 'asr'),
    mkdir: system.mkdir,
  })

  const talk: TalkKey = new TalkKey({
    time,
    config: () => config.talk,
    microphone: talkMicrophone(ears.mic),
    recognizer,
    bank,
    tip,
    turn,
    hearer,
    dictation,
    permission: () => permissions.current()?.microphone ?? 'undetermined',
    hush: () => quiet(),
    stopOthers: () => ears.call.stop('按了右 ⌥'),
    log,
  })

  const micChanged = ears.mic.onChange
  ears.mic.onChange = () => {
    micChanged?.()
    report()
  }
  ears.mic.onGaveUp = () => giveUp(ears.mic.status().permissionDenied ? '没有麦克风权限' : '录音进程连着退出三次')
  built = true

  // ---- state --------------------------------------------------------------

  /** Why it cannot do all of `listen` now. */
  function missing(): string | undefined {
    if (broken)
      return broken
    if (Object.values(system.helpers).some(path => !system.exists(path)))
      return '小程序没编出来'
    if (!vocabularyLoaded)
      return '还没拿到词表'
    if (modelProblem)
      return modelProblem
    if (!listenPermitted(permissions.current()))
      return '麦克风或输入监控还没授权'
    return undefined
  }

  function report(): void {
    if (!built || disposed)
      return
    const busy = talk.busy() || ears.call.active()
    const mic = ears.wake.micHeld()
    const { phase } = turn.current()
    const key = `${busy} ${mic} ${phase}`
    if (key === lastBusy)
      return
    lastBusy = key
    send({ v: 1, type: 'listen.busy', busy, mic, phase })
  }

  async function page(): Promise<Page> {
    if (!pageOpen)
      return {}
    const whisperWhy = await models.problem('whisper')
    const downloading = models.downloading('whisper')
    const text = await models.statusText('whisper')
    const vp = await ears.voiceprint.status()
    const kws = keywordModel() ? undefined : '唤醒词模型不完整'
    const asr = await models.problem('asr')
    return {
      permissions: permissions.rows(),
      status: ears.wake.statusText(),
      why: missing() ?? '',
      active: running,
      error: pageError ?? '',
      models: [
        { kind: 'kws', name: '唤醒词模型', ok: !kws, downloading: models.downloading('kws') },
        { kind: 'asr', name: 'SenseVoice 模型', ok: !asr, downloading: models.downloading('asr') },
      ],
      whisper: { state: downloading ? 'downloading' : !whisperWhy ? 'ready' : text.includes('失败') ? 'failed' : 'missing', text },
      vp: { ...vp },
      aecStatus: { recorder: 'natsume-speech', text: config.wake.aec ? '回声消除开着' : '已关闭' },
    }
  }

  let stateQueue: Promise<void> = Promise.resolve()
  /** Tells the main layer whether it can listen, and what the page shows. */
  function state(): Promise<void> {
    stateQueue = stateQueue.then(async () => {
      if (disposed)
        return
      const rows = await page()
      const why = missing()
      const message: ListenOutbound = { v: 1, type: 'listen.state', ready: why === undefined, ...(why === undefined ? {} : { why: why.slice(0, 64) }), page: JSON.parse(JSON.stringify(rows)) as Page }
      const key = JSON.stringify(message)
      if (key === lastState)
        return
      lastState = key
      send(message)
    }).catch((error: unknown) => log('listen.state.failed', { error: error instanceof Error ? error.name : 'unknown' }))
    return stateQueue
  }

  function update(): void {
    apply()
    void state()
  }

  function giveUp(why: string): void {
    if (broken)
      return
    broken = why
    log('listen.giveup', { why })
    // Not inside the call of the part that failed.
    system.time.after(0, update)
  }

  /** Looks at the permissions and the models, and again later while something is missing. */
  function check(): Promise<void> {
    checking ??= (async () => {
      stopPoll?.()
      stopPoll = undefined
      await permissions.refresh().catch(() => {})
      const asr = await models.problem('asr')
      const whisperWhy = await models.problem('whisper')
      modelProblem = !keywordModel() ? '唤醒词模型不完整' : asr ? 'SenseVoice 模型不完整' : whisperWhy ? 'Whisper 模型还没下载' : undefined
    })()
      .catch((error: unknown) => log('listen.check.failed', { error: error instanceof Error ? error.name : 'unknown' }))
      .then(async () => {
        checking = undefined
        if (disposed)
          return
        apply()
        await state()
        if (!disposed && !broken && missing() !== undefined && !stopPoll) {
          stopPoll = system.time.after(POLL_SECONDS, () => {
            stopPoll = undefined
            void check()
          })
        }
      })
    return checking
  }

  // ---- the key and the microphone ------------------------------------------

  function onKeyLine(line: string): void {
    const event = parseTalkLine(line)
    if (!event || !running)
      return
    if ('permission' in event) {
      // A new key program: a release of the old one never comes.
      talk.stop()
      if (!event.permission)
        giveUp('输入监控授权后要重开 AIRI')
    }
    else if (event.talk === 'down') {
      talk.down()
    }
    else if (event.talk === 'up') {
      talk.up()
    }
    else {
      talk.other()
    }
    report()
  }

  function start(): void {
    running = true
    const helper: TipHelper = createTipHelper(
      (line, gaveUp) => system.spawnTip(line, () => {
        gaveUp()
        giveUp('提示小程序连着退出三次')
      }),
      system.time,
      {
        key: (key) => {
          hearer.previewKey(key)
          report()
        },
        press: (panel, button) => void pending.choose(panel, button),
        restarted: () => {
          tip.lost()
          pending.lost()
          dictation.lost()
          // Its card is gone: the command must not run unseen.
          hearer.cancelPending()
        },
      },
    )
    tipHelper = helper
    keys = system.spawnKeys(onKeyLine, () => giveUp('按键小程序连着退出三次'))
    keys.send(TALK_ON)
    // Until the first word of the watcher, a meeting application counts as open.
    ears.wake.setMeetingApp(true)
    stopMeetingApp = system.watchMeetingApp(open => ears.wake.setMeetingApp(open), () => giveUp('会议软件的小程序连着退出三次'))
    ears.wake.arm()
    reminders.refresh()
    void engines.warm()
    if (system.files.read(primedMark) === undefined)
      void prime()
    log('listen.start')
    report()
  }

  function stop(): void {
    running = false
    stopMeetingApp?.()
    stopMeetingApp = undefined
    keys?.stop()
    keys = undefined
    talk.stop()
    ears.voiceprint.cancel('停了')
    ears.call.stop('停了')
    hearer.cancelPending()
    ears.wake.disarm()
    pending.close(false)
    tip.hide()
    if (turn.current().phase !== 'idle')
      turn.event('cancel')
    pool.unloadAll()
    const helper = tipHelper
    // The clipboard that dictation borrowed comes back first.
    system.time.after(RESTORE_SECONDS * 2, () => {
      helper?.stop()
      if (tipHelper === helper) {
        tipHelper = undefined
        dictation.lost()
      }
    })
    log('listen.stop')
    report()
  }

  function apply(): void {
    const should = wanted && !disposed && missing() === undefined
    if (should && !running)
      start()
    else if (!should && running)
      stop()
  }

  function alive(): void {
    stopAlive?.()
    stopAlive = undefined
    if (!wanted)
      return
    stopAlive = system.time.after(ALIVE_SECONDS, () => {
      stopAlive = undefined
      wanted = false
      log('listen.alone')
      update()
    })
  }

  // ---- messages -------------------------------------------------------------

  async function onPage(message: Record<string, unknown>): Promise<void> {
    pageOpen = true
    pageError = undefined
    const redraw = (): void => void state()
    switch (message.type) {
      case 'listenPermission':
        await permissions.onPage(message)
        await check()
        return
      case 'downloadWhisper':
      case 'listenDownload': {
        const kind = message.type === 'downloadWhisper' ? 'whisper' : message.kind
        if (kind === 'kws' || kind === 'asr' || kind === 'whisper') {
          void models.download(kind).catch(() => {}).then(() => check())
          await state()
        }
        return
      }
      case 'vpEnroll':
      case 'vpDownload': {
        const done = message.type === 'vpEnroll' ? await ears.voiceprint.enroll(redraw) : ears.voiceprint.download(redraw)
        if (!done.ok)
          pageError = done.why
        break
      }
      case 'vpCancel':
        ears.voiceprint.cancel('设置页按了停')
        break
      case 'vpForget': {
        const done = ears.voiceprint.forget(String(message.name ?? ''))
        if (!done.ok)
          pageError = done.why
        break
      }
      default:
        await check()
        return
    }
    await state()
  }

  function handle(message: ListenInbound): void {
    if (disposed)
      return
    switch (message.type) {
      case 'listen.configure': {
        const before = config
        config = listenConfigs(message.values, cache)
        if (before.recognition.asr !== config.recognition.asr)
          engines.modeChanged()
        if (message.files) {
          setFiles(message.files)
        }
        else if (stopWatchFiles) {
          // The current settings no longer have a word list. Never keep listening with the old one.
          stopWatchFiles()
          stopWatchFiles = undefined
          vocabulary.path = ''
          vocabularyOptions.privatePath = undefined
          vocabularyLoaded = false
          apply()
        }
        ears.settingsChanged()
        void check()
        return
      }
      case 'listen.facts':
        reduceMotion = message.reduceMotion
        if (message.meeting !== facts.meeting)
          ears.wake.setMeeting(message.meeting)
        if (message.locked !== facts.locked)
          ears.wake.setLocked(message.locked)
        facts = { meeting: message.meeting, locked: message.locked }
        return
      case 'listen.speaking':
        speakingUntil = message.ms > 0 ? system.time.now() + message.ms / 1000 : Math.min(speakingUntil, system.time.now())
        return
      case 'listen.woke':
        ears.wake.woke()
        facts = { ...facts, locked: false }
        return
      case 'listen.active': {
        const changed = wanted !== message.on
        wanted = message.on
        alive()
        if (changed)
          update()
        return
      }
      case 'listen.page':
        void onPage(message.message).catch((error: unknown) => log('listen.page.failed', { error: error instanceof Error ? error.name : 'unknown' }))
    }
  }

  return {
    handle,
    /** For the tests: what was asked for is told. */
    idle: async (): Promise<void> => {
      await checking
      await stateQueue
    },
    dispose(): void {
      if (running)
        stop()
      disposed = true
      stopPoll?.()
      stopAlive?.()
      stopWatchFiles?.()
      ears.dispose()
      tipHelper?.stop()
      pool.unloadAll()
    },
  }
}

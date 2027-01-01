/**
 * The self-check of what the extension relies on in the official app (AIRI 0.16.2 and 0.17.3).
 *
 * It only reads. Nothing in the official app is opened, shown, or changed, and a start does not wait for it.
 * Each item is judged by itself: what does not match is logged with its id and what it affects, and is a line in
 * the settings window, and the rest goes on. What cannot be judged yet, such as a page that still loads, counts as nothing.
 */
import type { Clock, Logger, TimerHandle } from './ports'

import { logLine } from './ports'

/** What is checked, what you read about it, and what stops working without it (`affects` is the word in the log). */
export const AIRI_CHECKS = Object.freeze([
  { id: 'token-file', name: '官方频道配置', effect: '气泡收不到官方的回答。', affects: 'chat-reactions' },
  { id: 'channel', name: '官方频道登录', effect: '气泡收不到官方的回答，嘴和表情也不跟着回答动。', affects: 'chat-reactions' },
  { id: 'character-window', name: '官方角色窗', effect: '官方角色窗可能藏不掉，桌面上会有两个夏目。', affects: 'single-natsume' },
  { id: 'main-page', name: '官方主页面', effect: '双击她打不开聊天，回答不会念出来，「问夏目」看不出官方有没有出错。', affects: 'chat-and-reading' },
  { id: 'current-chat', name: '官方当前聊天', effect: '官方登录后没选中任何聊天时补不上，这时问的话会丢。', affects: 'ask-delivery' },
  { id: 'chat-state', name: '官方聊天状态', effect: '「问夏目」看不出官方在不在回答，出错时要等到超时。', affects: 'ask-state' },
  { id: 'voice-setting', name: '官方声音开关', effect: '聊天回答不再念出来。', affects: 'reading' },
  { id: 'chat-button', name: '打开官方聊天的请求', effect: '双击她和右键菜单的「聊天」打不开官方聊天。', affects: 'chat-open' },
  { id: 'chat-window', name: '官方聊天窗', effect: '打开聊天时认不出聊天窗，或问题放不进输入框。', affects: 'chat-draft' },
] as const)

export type AiriCheckId = typeof AIRI_CHECKS[number]['id']
/** `unknown`: it cannot be judged now. It changes nothing that was found before. */
export type AiriCheckState = 'ok' | 'bad' | 'unknown'

/** How many failures of one kind in a row make a channel item a mismatch. One can be from a start or a restart. */
export const CHANNEL_FAILURES = 3

export interface AiriProblem {
  id: AiriCheckId
  name: string
  effect: string
}

/** What was found. It keeps only the items that do not match. */
export class AiriCheck {
  private readonly bad = new Set<AiriCheckId>()
  /** The channel failures of one item that came in a row. */
  private streak: { id: AiriCheckId, count: number } | undefined

  constructor(
    private readonly logger: Logger,
    private readonly changed: () => void,
  ) {}

  set(id: AiriCheckId, state: AiriCheckState): void {
    if (state === 'unknown' || (state === 'bad') === this.bad.has(id))
      return
    if (state === 'bad') {
      this.bad.add(id)
      const affects = AIRI_CHECKS.find(item => item.id === id)!.affects
      this.logger.warn(logLine('airi-check', { item: id, state: 'mismatch', affects }))
    }
    else {
      this.bad.delete(id)
      this.logger.info(logLine('airi-check', { item: id, state: 'ok' }))
    }
    this.changed()
  }

  /** In the order of the list. */
  problems(): AiriProblem[] {
    return AIRI_CHECKS.filter(item => this.bad.has(item.id)).map(({ id, name, effect }) => ({ id, name, effect }))
  }

  /** What a failure of the channel says. A server that is not up yet says nothing about either item. */
  channelFailed(cause: string): void {
    const config = cause === 'config-invalid' || cause === 'tls-not-supported' || cause.startsWith('config-unreadable')
    const refused = cause === 'auth-rejected' || cause === 'auth-timeout' || cause === 'announce-timeout' || cause === 'server-error'
    if (!config && !refused) {
      this.streak = undefined
      return
    }
    // A server that refuses was reached with a configuration that could be read.
    if (refused)
      this.set('token-file', 'ok')
    const id = config ? 'token-file' : 'channel'
    const count = this.streak?.id === id ? this.streak.count + 1 : 1
    this.streak = { id, count }
    if (count >= CHANNEL_FAILURES)
      this.set(id, 'bad')
  }

  channelReady(): void {
    this.streak = undefined
    this.set('token-file', 'ok')
    this.set('channel', 'ok')
  }

  sessionGuard(state: string): void {
    if (state === 'installed' || state === 'already')
      this.set('current-chat', 'ok')
    else if (state === 'no-app' || state === 'no-store' || state === 'no-method')
      this.set('current-chat', 'bad')
  }
}

/** What the checks read in the official app. Each call reads only. */
export interface OfficialProbe {
  /** The window of the official main page, or nothing when there is none. */
  mainWindow: () => { id: number, visible: boolean } | undefined
  /** See `probeAiriChatStores`. */
  chatStores: () => Promise<'ok' | 'bad' | 'loading'>
  /** The same reading that a chat answer uses. */
  voice: () => Promise<'on' | 'off' | 'unknown'>
  /** The mode that the official app gives for its chat button, or `false` without a known answer. */
  chatMode: () => Promise<string | false>
  /** The chat window of that mode, after the chat was asked for: whether it is there and has its box. */
  chatWindow: (mode: 'legacy' | 'floating') => Promise<'ok' | 'bad' | 'unknown'>
}

/** The official pages are made while the app starts. A reading that is not ready is taken again. */
export const PROBE_RETRY_MS = 1000
export const PROBE_TRIES = 30
const CHAT_BUTTON_TRIES = 3
/** When the session guard says nothing in this time, the check runs all the same. */
export const PROBE_FALLBACK_MS = 45_000

export class AiriCheckRunner {
  private running = false
  /** The opens in a row that failed and found no chat window with its box. */
  private missedOpens = 0
  private stopped = false
  private fallback: TimerHandle | undefined
  private pause: TimerHandle | undefined
  private wake: (() => void) | undefined

  constructor(
    private readonly probe: OfficialProbe,
    private readonly check: AiriCheck,
    private readonly clock: Clock,
  ) {}

  /** Runs the check later, unless `run` was called before. */
  startFallback(): void {
    this.fallback = this.clock.setTimeout(() => {
      this.fallback = undefined
      void this.run()
    }, PROBE_FALLBACK_MS)
  }

  /** One run at a time. It never throws. */
  async run(): Promise<void> {
    this.clearFallback()
    if (this.running || this.stopped)
      return
    this.running = true
    try {
      await this.read()
    }
    catch {
      // A page that went away in the middle says nothing.
    }
    finally {
      this.running = false
    }
  }

  /**
   * After an open of the official chat: its window and its box. An open that failed can have other causes, such
   * as a window that was closed at once, so it counts only when the next open finds the same.
   */
  async chatOpened(opened: boolean): Promise<void> {
    try {
      const mode = await this.probe.chatMode()
      if (this.stopped || (mode !== 'legacy' && mode !== 'floating'))
        return
      const state = await this.probe.chatWindow(mode)
      if (this.stopped || state === 'unknown')
        return
      this.missedOpens = state === 'bad' && !opened ? this.missedOpens + 1 : 0
      if (this.missedOpens !== 1)
        this.check.set('chat-window', state)
    }
    catch {
      // The same as above.
    }
  }

  stop(): void {
    this.stopped = true
    this.clearFallback()
    if (this.pause !== undefined)
      this.clock.clearTimeout(this.pause)
    this.pause = undefined
    this.wake?.()
  }

  private clearFallback(): void {
    if (this.fallback !== undefined)
      this.clock.clearTimeout(this.fallback)
    this.fallback = undefined
  }

  private async read(): Promise<void> {
    if (this.probe.mainWindow() === undefined) {
      this.check.set('main-page', 'bad')
      return
    }
    this.check.set('main-page', 'ok')
    const stores = await this.until(this.probe.chatStores, state => state !== 'loading', PROBE_TRIES)
    if (this.stopped)
      return
    // A store that never came is one that is not there.
    this.check.set('chat-state', stores === 'ok' ? 'ok' : 'bad')
    const voice = await this.until(this.probe.voice, word => word !== 'unknown', PROBE_TRIES)
    if (this.stopped)
      return
    this.check.set('voice-setting', voice === 'unknown' ? 'bad' : 'ok')
    const mode = await this.until(this.probe.chatMode, word => word !== false, CHAT_BUTTON_TRIES)
    if (!this.stopped)
      this.check.set('chat-button', mode === false ? 'bad' : 'ok')
  }

  private async until<T>(read: () => Promise<T>, done: (value: T) => boolean, tries: number): Promise<T> {
    let value = await read()
    for (let attempt = 1; attempt < tries && !this.stopped && !done(value); attempt += 1) {
      await new Promise<void>((resolve) => {
        this.wake = resolve
        this.pause = this.clock.setTimeout(resolve, PROBE_RETRY_MS)
      })
      this.pause = undefined
      value = await read()
    }
    return value
  }
}

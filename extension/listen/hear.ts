/**
 * After a sentence is recognized (`natsume-listen/hear.lua`): a preview and then the command, a new
 * reminder, a skill, or DeepSeek.
 *
 * The log has the route and the number of characters. It never has the words.
 */
import type { Scheduler } from '../watch/say'
import type { ActionPorts } from './actions'
import type { ListenConfig } from './config'
import type { PickResult, Picked } from './deepseek'
import type { Phrases } from './phrases'
import type { Judgement } from './rules'
import type { Skill } from './skills'
import type { Turn } from './turn'

import { CANNOT, createActions } from './actions'
import { mediaJudgement, openJudgement } from './rules'
import { isRecord, trimSpace } from './text'

export const HIDDEN = '提示条正在重试，这次没做。'

export type Source = 'wake'
export type TipKind = 'heard' | 'note'

export interface Tip {
  show: (kind: TipKind, text: string, seconds: number) => void
  hide: () => void
  /** The card before a command runs. `still` means that its bar does not count down. */
  preview: (heard: string, label: string, seconds: number, still: boolean, source?: Source) => void
}

export interface HearDeps extends Omit<ActionPorts, 'react' | 'note'> {
  judge: (text: string) => Judgement
  phrases: Phrases
  turn: Turn
  tip: Tip
  time: Scheduler
  config: () => ListenConfig
  reduceMotion: () => boolean
  /** The card cannot be shown now. */
  hidden?: () => boolean
  /** What the vocabulary means by the name of an application. */
  alias: (name: string) => string | undefined
  skills: () => readonly Skill[]
  pick: (text: string) => Promise<PickResult>
  log: (event: string, fields: Record<string, unknown>) => void
}

interface Pending {
  go: () => void
  stop?: () => void
}

type Command = Extract<Judgement, { kind: 'do' | 'now' }>

export class Hearer {
  private readonly deps: HearDeps
  private readonly run: ReturnType<typeof createActions>
  private pending: Pending | undefined
  private segment = 0

  constructor(deps: HearDeps) {
    this.deps = deps
    this.run = createActions({
      ...deps,
      react: (kind, line, options) => deps.turn.react(kind, line, options),
      note: (text, seconds) => deps.tip.show('note', text, seconds),
    })
  }

  /** A press of the key or a hit of the wake word starts a new segment. Older results then do nothing. */
  begin(): number {
    this.cancelPending()
    return ++this.segment
  }

  private react(kind: string, line: string): void {
    this.deps.turn.react(kind, line)
  }

  private note(text: string, seconds: number): void {
    this.deps.tip.show('note', text, seconds)
  }

  private cannot(): void {
    this.deps.tip.hide()
    this.react('failure', CANNOT)
    this.note(CANNOT, 3)
  }

  /** `byUser`: Esc. Otherwise something newer took its place. */
  cancelPending(byUser = false): boolean {
    const pending = this.pending
    if (!pending)
      return false
    this.pending = undefined
    pending.stop?.()
    this.deps.tip.hide()
    if (byUser) {
      this.note('取消了', 1.2)
      this.deps.turn.event('cancel')
    }
    return true
  }

  /** Esc or Return while a preview waits. True means that the key does not go on to the application. */
  previewKey(key: 'escape' | 'return'): boolean {
    if (!this.pending)
      return false
    if (key === 'escape')
      return this.cancelPending(true)
    this.pending.go()
    return true
  }

  private previewThenRun(heard: string, label: string, wait: boolean, run: () => void, segment: number, source?: Source): void {
    this.cancelPending()
    const { time, tip, turn, config, reduceMotion, hidden } = this.deps
    if (hidden?.()) {
      this.react('failure', HIDDEN)
      return
    }
    const pending: Pending = {
      go: () => {
        if (this.pending !== pending)
          return
        this.pending = undefined
        pending.stop?.()
        tip.hide()
        if (segment !== this.segment)
          return
        turn.event('task_started')
        run()
      },
    }
    this.pending = pending
    const { preview } = config()
    tip.preview(heard, label, preview, reduceMotion() || wait, source)
    if (!wait)
      pending.stop = time.after(preview, pending.go)
  }

  private command(heard: string, judged: Command, segment: number, source?: Source): void {
    if (judged.kind === 'do') {
      this.previewThenRun(heard, judged.label, false, () => this.run(judged.action), segment, source)
      return
    }
    this.deps.tip.hide()
    this.run(judged.action)
  }

  async handle(text: string, segment: number, source?: Source): Promise<void> {
    const { judge, config, turn, tip, pick, log } = this.deps
    const judged = judge(text)
    log('heard', { kind: judged.kind, route: judged.kind === 'none' ? undefined : judged.route, chars: [...text].length, source })
    if (judged.kind !== 'none') {
      this.command(text, judged, segment, source)
      return
    }
    tip.show('heard', `「${text}」`, 2.5)
    if (!config().useDeepseek) {
      this.cannot()
      return
    }
    turn.event('task_started')
    const result = await pick(text)
    if (segment !== this.segment)
      return
    if ('failure' in result) {
      log('deepseek.failed', { failure: result.failure, status: result.status })
      this.cannot()
      return
    }
    this.act(text, result.picked, segment, source)
  }

  private act(text: string, { name, args }: Picked, segment: number, source?: Source): void {
    const { log, skills, reminders, phrases, tip } = this.deps
    // The name of the tool only: the arguments repeat what was said.
    log('deepseek.picked', { tool: name })
    if (name.startsWith('skill_')) {
      const skill = skills().find(item => `skill_${item.name}` === name)
      if (skill)
        this.skill(text, skill, args, segment, source)
      else
        this.cannot()
      return
    }
    if (name === 'list_reminders' && reminders()) {
      tip.hide()
      this.run({ type: 'reminders' })
      return
    }
    if (name === 'add_reminder' && reminders()) {
      this.addReminder(text, args, segment, source)
      return
    }
    const media = name === 'media_control' && typeof args.cmd === 'string' ? mediaJudgement(phrases, args.cmd) : undefined
    if (media && media.kind !== 'none') {
      this.command(text, media, segment, source)
      return
    }
    const app = name === 'open_app' && typeof args.app === 'string' ? trimSpace(args.app) : ''
    if (app !== '') {
      this.command(text, openJudgement(this.deps.alias(app) ?? app), segment, source)
      return
    }
    // `chat` has nowhere to go without the chat card, and `cannot_do` says it itself.
    this.cannot()
  }

  private skill(text: string, skill: Skill, args: Record<string, unknown>, segment: number, source?: Source): void {
    const values = Object.values(args)
      .filter(value => !isRecord(value) && !Array.isArray(value) && value !== null && String(value) !== '')
      .map(String)
      .sort()
    const name = skill.label ?? skill.name
    const label = values.length > 0 ? `${name}：${values.join(' · ')}` : name
    this.previewThenRun(text, label, skill.confirm === true, () => {
      try {
        skill.run(args, (worked, line) => {
          this.deps.log('skill.done', { skill: skill.name, worked })
          this.react(worked ? 'success' : 'failure', line ?? (worked ? '好了。' : '没做成。'))
        })
      }
      catch (error) {
        // The name of the error only: its message may repeat what was said.
        this.deps.log('skill.failed', { skill: skill.name, error: error instanceof Error ? error.name : typeof error })
        this.react('failure', '……这个插件出错了。')
      }
    }, segment, source)
  }

  private addReminder(text: string, args: Record<string, unknown>, segment: number, source?: Source): void {
    const reminders = this.deps.reminders()!
    const title = typeof args.title === 'string' ? trimSpace(args.title) : ''
    if (title === '' || !reminders.voiceAdd) {
      this.cannot()
      return
    }
    const asked = typeof args.list === 'string' && args.list !== '' ? args.list : undefined
    const due = typeof args.due === 'string' ? args.due : undefined
    const label = `加提醒：${title} · ${reminders.dueText(due)} · ${asked ?? (reminders.defaultList || '默认列表')}`
    this.previewThenRun(text, label, false, () => {
      reminders.add({ title, due, list: asked }, (result, error) => {
        if (!result) {
          this.react('failure', CANNOT)
          this.note(reminders.errorText(error), 4)
          return
        }
        this.react('success', '记下了。')
        if (result.fellBack)
          this.note(`没找到「${asked}」，放进了「${result.list}」`, 3)
      })
    }, segment, source)
  }
}

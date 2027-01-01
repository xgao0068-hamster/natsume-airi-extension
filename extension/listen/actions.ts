/** Does what a judgement says. All effects go through ports. */
import type { MediaOutcome } from './media'
import type { ReminderService } from './reminders'
import type { Action } from './rules'
import type { ReactOptions } from './turn'
import type { Shortcut } from './vocabulary'

export const CANNOT = '这个我做不了。'
export const NOTHING_PLAYS = '没有在放的。'

export interface ActionPorts {
  react: (kind: string, line?: string, options?: ReactOptions) => void
  note: (text: string, seconds: number) => void
  /** A command of hers. It may belong to another part, such as the weather or the study focus. */
  command: (command: string) => void
  openApp: (name: string, done: (opened: boolean) => void) => void
  openUrl: (url: string) => void
  openFile: (path: string) => void
  runShortcut: (name: string, done: (worked: boolean) => void) => void
  /** Reloads Hammerspoon. */
  reload: () => void
  reminders: () => ReminderService | undefined
  /** Play, pause, next, or previous for what plays now. */
  media: (command: string, done: (outcome: MediaOutcome) => void) => void
  /** The home folder, for `~` in the path of a shortcut. */
  home: string
}

export function createActions(ports: ActionPorts): (action: Action) => void {
  function refuse(): void {
    ports.react('failure', CANNOT)
    ports.note(CANNOT, 3)
  }

  function media(command: string): void {
    ports.media(command, (outcome) => {
      if (outcome === 'done') {
        ports.react('success', '好了。')
      }
      else if (outcome === 'idle') {
        ports.react('failure', NOTHING_PLAYS)
      }
      else if (outcome === 'unknown') {
        ports.react('failure', CANNOT)
        ports.note('读不到现在在放什么，没有动它', 3)
      }
      else {
        ports.react('failure', '没做成。')
      }
    })
  }

  function shortcut({ do: does, reply }: Shortcut): void {
    if (does.url) {
      ports.openUrl(does.url)
    }
    else if (does.file) {
      ports.openFile(does.file.replace(/^~/, () => ports.home))
    }
    else if (does.shortcuts) {
      ports.runShortcut(does.shortcuts, (worked) => {
        if (!worked)
          ports.react('failure', '这个快捷指令没跑起来。')
      })
    }
    else if (does.launcher) {
      refuse()
      return
    }
    else if (does.natsume) {
      ports.command(does.natsume)
      return
    }
    else {
      return
    }
    ports.react('success', reply ?? '好了。')
  }

  /** How many things are left today. */
  function today(): void {
    const reminders = ports.reminders()
    reminders?.today((items, error) => {
      if (!items) {
        ports.react('failure', CANNOT)
        ports.note(reminders.errorText(error), 4)
        return
      }
      const dated = items.filter(item => item.due !== undefined).length
      ports.react('success', dated === 0 ? '今天没有到期的事。' : `今天还有 ${dated} 件事。`, { feedback: 'readPaper' })
    })
  }

  return (action) => {
    switch (action.type) {
      case 'natsume':
        ports.command(action.command)
        return
      case 'shortcut':
        shortcut(action.shortcut)
        return
      case 'reload':
        ports.reload()
        return
      case 'reminders':
        today()
        return
      case 'media':
        media(action.command)
        return
      case 'cannot':
        refuse()
        return
      case 'open-app':
        ports.openApp(action.name, (opened) => {
          if (opened) {
            ports.react('success', '好了。')
            return
          }
          ports.react('failure', '没找到这个应用。')
          // The name is only in the tip on this Mac: a spoken line goes to the voice service.
          ports.note(`没找到「${action.name}」`, 3)
        })
    }
  }
}

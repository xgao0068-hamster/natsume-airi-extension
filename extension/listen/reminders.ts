/** What the voice commands need from the reminders. The part that moved the reminders gives it. */
export interface TodayItem {
  due?: number
  overdue?: boolean
}

export interface NewReminder {
  title: string
  due?: string
  list?: string
}

export interface ReminderService {
  /** Whether a reminder can be added by voice (`reminders.voiceAdd`). */
  voiceAdd: boolean
  defaultList: string
  lists: () => string[]
  dueText: (due: string | undefined) => string
  errorText: (error: unknown) => string
  today: (done: (items: TodayItem[] | undefined, error?: unknown) => void) => void
  add: (item: NewReminder, done: (result: { list: string, fellBack?: boolean } | undefined, error?: unknown) => void) => void
}

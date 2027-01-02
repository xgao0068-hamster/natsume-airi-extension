/** What is shared of the count of use (PRO-1639): the commands of Raycast, and what the window is told. */

/** The commands of the Raycast extension that tell of their use. "问夏目" is counted by its question. */
export const RAYCAST_COMMANDS = ['show', 'hide', 'bigger', 'smaller', 'home', 'say', 'quiet', 'unquiet', 'shortcut', 'settings', 'progress', 'leaving'] as const
export type RaycastCommand = typeof RAYCAST_COMMANDS[number]

export interface UsageView {
  /** The switch. */
  on: boolean
  /** The last days, the most used first. */
  used: Array<{ label: string, n: number, detail?: string }>
  unused: string[]
}

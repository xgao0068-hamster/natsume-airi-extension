/** The `listen.*` settings that the logic reads, with the names and defaults of `listen.lua`. */
export interface ListenConfig {
  /** Seconds that the preview shows before a command runs. */
  preview: number
  useDeepseek: boolean
  /** Seconds without news after which a turn is taken back. */
  turnMax: number
  shortcutFuzz: number
  wakeFuzz: number
  deepseek: { url: string, model: string, timeout: number }
}

export const DEFAULT_LISTEN_CONFIG: Readonly<ListenConfig> = Object.freeze({
  preview: 1,
  useDeepseek: true,
  turnMax: 60,
  shortcutFuzz: 0.2,
  wakeFuzz: 0.4,
  deepseek: { url: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', timeout: 4 },
})

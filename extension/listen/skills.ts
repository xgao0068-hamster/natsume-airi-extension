/** Something that another part can do by voice (`core/skills.lua`). DeepSeek picks it by its description. */
export interface Skill {
  /** Lower case letters, digits, and `_`. */
  name: string
  /** What the preview shows. */
  label?: string
  description: string
  /** The `properties` of a JSON Schema. */
  params?: Record<string, unknown>
  required?: string[]
  /** The preview waits for Return. */
  confirm?: boolean
  run: (args: Record<string, unknown>, done: (worked: boolean, line?: string) => void) => void
}

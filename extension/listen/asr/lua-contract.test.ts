/** What recognition must share with `natsume-listen`, read from its files. */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { DEFAULT_RECOGNITION_CONFIG } from './config'
import { whisperHint } from './recognizer'
import { CONTEXT_CALL, CONTEXT_KEY } from './soniox'

const lua = (name: string): string => readFileSync(new URL(`../../legacy-fixtures/plugins/natsume-listen/${name}`, import.meta.url), 'utf8')

describe('the same as Hammerspoon', () => {
  it('tells Soniox the same context', () => {
    const asr = lua('asr.lua')
    expect(asr).toContain(`local SX_CONTEXT = "${CONTEXT_KEY}"`)
    expect(asr).toContain(`local SX_CMD = "${CONTEXT_CALL}"`)
  })

  it('has the same hint for dictation', () => {
    expect(lua('asr.lua')).toContain(`return "${whisperHint('dictate')}"`)
  })

  it('has the same defaults', () => {
    const listen = lua('listen.lua')
    const { asr, live, localEnd, svLang, soniox } = DEFAULT_RECOGNITION_CONFIG
    expect(listen).toContain(`asr = "${asr}"`)
    expect(listen).toContain(`live = ${live}`)
    expect(listen).toContain(`localEnd = ${localEnd}`)
    expect(listen).toContain(`svLang = "${svLang}"`)
    expect(listen).toContain(`soniox = { model = "${soniox.model}", timeout = ${soniox.timeout}, final = ${soniox.final} }`)
  })
})

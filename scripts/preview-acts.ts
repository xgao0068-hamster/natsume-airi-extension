/**
 * A tool for development: it asks the running extension to show one face, action, or trigger after
 * another, through the `act` command of the control socket. It is not part of the extension.
 *
 *   npx tsx scripts/preview-acts.ts              a numbered list; type a number or a name
 *   npx tsx scripts/preview-acts.ts face.smug    one of them
 *   npx tsx scripts/preview-acts.ts faces        every face in turn; also `actions` and `triggers`
 *
 * She does nothing while she is hidden or quiet. `NATSUME_SOCKET` names another socket.
 */

import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { argv, env, stdin, stdout } from 'node:process'
import { createInterface } from 'node:readline/promises'
import { setTimeout as sleep } from 'node:timers/promises'

import { ACT_NAMES, ACTION_NAMES, FACE_NAMES, TRIGGER_NAMES } from '../extension/shared/performances'
import { ACTIONS, FACES } from '../extension/stage/src/performance-data'

const SOCKET = env.NATSUME_SOCKET ?? join(homedir(), 'Library', 'Application Support', 'natsume', 'natsume.sock')
/** The time between two of a row, in milliseconds. */
const STEP_MS = 3500

const ORDER: readonly string[] = [...FACE_NAMES.map(name => `face.${name}`), ...ACTION_NAMES.map(name => `action.${name}`), ...TRIGGER_NAMES]
const GROUPS: Readonly<Record<string, readonly string[]>> = {
  faces: FACE_NAMES.map(name => `face.${name}`),
  actions: ACTION_NAMES.map(name => `action.${name}`),
  triggers: TRIGGER_NAMES,
}

function label(name: string): string {
  const face = FACE_NAMES.find(item => `face.${item}` === name)
  if (face)
    return FACES[face].label
  const action = ACTION_NAMES.find(item => `action.${item}` === name)
  return action ? ACTIONS[action].label : '触发'
}

/** Sends one `act` command and returns the answer line. */
function send(name: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(SOCKET)
    let answer = ''
    socket.setEncoding('utf8')
    socket.setTimeout(3000, () => socket.destroy(new Error('no answer')))
    socket.on('error', reject)
    socket.on('connect', () => socket.write(`${JSON.stringify({ v: 1, type: 'act', name })}\n`))
    socket.on('data', (data) => {
      answer += data
      if (answer.includes('\n')) {
        resolve(answer.trim())
        socket.end()
      }
    })
    socket.on('close', () => resolve(answer.trim()))
  })
}

async function show(name: string): Promise<void> {
  stdout.write(`${name} (${label(name)}) ${await send(name)}\n`)
}

/** One name, or every name of a group with a pause after each. It returns `false` for a word that is neither. */
async function run(word: string): Promise<boolean> {
  const group = GROUPS[word]
  if (group) {
    for (const name of group) {
      await show(name)
      await sleep(STEP_MS)
    }
    return true
  }
  const name = /^\d+$/.test(word) ? ORDER[Number(word) - 1] : ACT_NAMES.find(item => item === word)
  if (name === undefined)
    return false
  await show(name)
  return true
}

async function main(): Promise<void> {
  const word = argv[2]
  if (word !== undefined) {
    if (!await run(word))
      throw new Error(`unknown name: ${word}`)
    return
  }
  stdout.write(`${ORDER.map((name, index) => `${index + 1}. ${name} (${label(name)})`).join('\n')}\n`)
  stdout.write('输入编号或名字；faces、actions、triggers 依次演示一组；直接回车退出。\n')
  const input = createInterface({ input: stdin, output: stdout })
  for (;;) {
    const line = (await input.question('> ')).trim()
    if (line === '')
      break
    if (!await run(line))
      stdout.write('没有这个名字。\n')
  }
  input.close()
}

main().catch((error: unknown) => {
  stdout.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})

/**
 * The part of `measure:cpu` and `measure:stage` that asks the machine and touches files. The rules are in
 * `measure-report.ts`.
 */

import type { ProcessSample } from './cpu-sample'
import type { Result, TableEntry } from './measure-report'

import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'

import { parsePs, PS_ARGS } from './cpu-sample'
import { compareLines, gateFailures, parseFootprint, parsePower, parseResult, parseTable, PS_TABLE_ARGS, refusal } from './measure-report'

const run = promisify(execFile)
const MOST_OUTPUT = 16 * 1024 * 1024

/** The output of a command, or `undefined` when it fails. */
async function output(command: string, args: string[]): Promise<string | undefined> {
  try {
    return (await run(command, args, { maxBuffer: MOST_OUTPUT, timeout: 10_000 })).stdout
  }
  catch {
    return undefined
  }
}

export async function lookTimes(): Promise<ProcessSample[]> {
  return parsePs((await run('ps', PS_ARGS, { maxBuffer: MOST_OUTPUT })).stdout)
}

export async function lookTable(): Promise<Map<number, TableEntry>> {
  return parseTable((await run('ps', PS_TABLE_ARGS, { maxBuffer: MOST_OUTPUT })).stdout)
}

/** The footprint in MiB of each process that could be read. */
export async function footprintsOf(pids: readonly number[]): Promise<Map<number, number>> {
  const found = new Map<number, number>()
  for (const pid of pids) {
    const text = await output('footprint', [String(pid)])
    const mb = text === undefined ? undefined : parseFootprint(text)
    if (mb === undefined)
      console.info(`没读到进程 ${pid} 的 footprint。`)
    else
      found.set(pid, mb)
  }
  return found
}

export async function machineModel(): Promise<string> {
  const model = (await output('sysctl', ['-n', 'hw.model']))?.trim()
  if (!model)
    throw new Error('读不到机器型号（sysctl -n hw.model）。')
  return model
}

export async function powerSource(): Promise<string | null> {
  return parsePower(await output('pmset', ['-g', 'batt']) ?? '')
}

/** The commit of a checkout, with `+改动` when it has changes. */
export async function commitOf(repo: string): Promise<string | null> {
  const head = (await output('git', ['-C', repo, 'rev-parse', '--short=12', 'HEAD']))?.trim()
  if (!head)
    return null
  const changes = await output('git', ['-C', repo, 'status', '--porcelain'])
  return changes?.trim() ? `${head}+改动` : head
}

/** Reads the older result before a new one is saved, so that both may be one file. */
export async function readOld(path: string | undefined): Promise<Result | undefined> {
  return path === undefined ? undefined : parseResult(await readFile(path, 'utf8'))
}

/** Saves, compares, and checks the gates. A failure gives an exit code that is not 0. */
export async function finish(result: Result, old: Result | undefined, json: string | undefined): Promise<void> {
  if (json !== undefined) {
    await mkdir(dirname(json), { recursive: true })
    await writeFile(json, `${JSON.stringify(result, null, 2)}\n`)
    console.info(`\n结果存到 ${json}。`)
  }
  const refused = old && refusal(old, result)
  if (refused) {
    console.error(`\n不能比较：${refused}`)
    process.exitCode = 1
  }
  else if (old) {
    console.info(`\n${compareLines(old, result).join('\n')}`)
  }
  const failures = gateFailures(result, refused ? undefined : old)
  if (failures.length > 0) {
    console.error(`\n没过门槛：\n${failures.map(line => `  ${line}`).join('\n')}`)
    process.exitCode = 1
  }
}

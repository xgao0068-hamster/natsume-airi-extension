/**
 * Measures how well she keeps the beat of a sound, with no window and no microphone. See `lib/beat-meter.ts`.
 *
 *   npx tsx scripts/measure-beat.ts song.wav [--beats song.beats.txt] [--latency 180] [--jitter 20]
 *   npx tsx scripts/measure-beat.ts --synthetic
 *
 * The beats are one time in seconds per line (the label track of an audio editor does). By default the file
 * beside the sound with `.beats.txt` in place of `.wav` is used when it is there. Without beats, only how well
 * the tracker agrees with itself is told. `--synthetic` runs the made-up songs of the specs.
 */
import type { Score } from './lib/beat-meter'
import type { Case } from './lib/beat-synth'

import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import process from 'node:process'
import { parseArgs } from 'node:util'

import { consistency, parseBeats, readWav, runSound, scoreRun } from './lib/beat-meter'
import { BEAT_CASES, NO_BEAT_CASES } from './lib/beat-synth'

const percent = (value: number): string => Number.isNaN(value) ? '-' : `${Math.round(value * 100)}%`
const number = (value: number, digits = 0): string => Number.isNaN(value) ? '-' : value.toFixed(digits)

function row(name: string, score: Score): Record<string, string | number> {
  return {
    'song': name,
    'landings': score.landings,
    'p90 ms': number(score.p90),
    'on beat': percent(score.onBeat),
    'half beat off': percent(score.halfBeat),
    'median ms': number(score.median),
    'locked': percent(score.locked),
    'lock after s': number(score.lockAfter, 1),
    'moving s': number(score.moved, 1),
    'blind s': number(score.blind, 1),
    'head lag ms': number(score.headLag),
  }
}

function synthetic(cases: readonly Case[], latencyMs: number, jitterMs: number): void {
  const rows = cases.map((item) => {
    const song = item.make()
    const run = runSound(song.samples, { latencyMs, jitterMs, hold: item.hold })
    return row(item.name, scoreRun(run, song.beats, song.sections, latencyMs))
  })
  console.table(rows)
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { beats: { type: 'string' }, latency: { type: 'string' }, jitter: { type: 'string' }, synthetic: { type: 'boolean' } },
  })
  const latencyMs = Number(values.latency ?? 0)
  const jitterMs = Number(values.jitter ?? 0)
  if (!Number.isFinite(latencyMs) || !Number.isFinite(jitterMs))
    throw new Error('--latency and --jitter are milliseconds')
  if (values.synthetic) {
    synthetic([...BEAT_CASES, ...NO_BEAT_CASES], latencyMs, jitterMs)
    return
  }
  const file = positionals[0]
  if (!file)
    throw new Error('usage: measure-beat.ts <sound.wav> [--beats <file>] [--latency <ms>] [--jitter <ms>] | --synthetic')
  const beside = file.replace(/\.wav$/i, '.beats.txt')
  const labels = values.beats ?? (beside !== file && existsSync(beside) ? beside : undefined)
  const run = runSound(readWav(await readFile(file)), { latencyMs, jitterMs })
  if (labels) {
    const { beats, sections } = parseBeats(await readFile(labels, 'utf8'))
    console.table([row('file', scoreRun(run, beats, sections, latencyMs))])
  }
  const own = consistency(run)
  const sorted = [...own.steps].sort((a, b) => a - b)
  const at = (share: number): string => number(sorted[Math.floor(share * (sorted.length - 1))] ?? Number.NaN)
  console.log(`beat kept: ${percent(own.locked)} of ${number(run.seconds)} s; landings: ${run.landings.length}`)
  console.log(`periods told: ${own.periods.length === 0 ? '-' : `${Math.min(...own.periods)} to ${Math.max(...own.periods)} ms`}`)
  console.log(`the beat moved between two tellings: median ${at(0.5)} ms, p90 ${at(0.9)} ms`)
  console.log('time line (s: period of the move in ms, "-" for none):')
  let last: number | undefined
  for (const item of run.told) {
    const period = item.beat?.period
    if (period === undefined ? last !== undefined : last === undefined || Math.abs(period - last) > last * 0.03)
      console.log(`  ${item.at.toFixed(1)}: ${period ?? '-'}`)
    last = period
  }
}

await main()

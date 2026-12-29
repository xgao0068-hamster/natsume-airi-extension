import type { FSWatcher } from 'node:fs'
import type { SettingsPath, SettingsSource, Values } from '../settings/store'
import type { Logger } from './ports'

import { watch } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

import { readSettings } from '../settings/store'
import { ALL_SYNC_FILES } from '../sync/merge'
import { MENU_FILES } from './menu-items'
import { logLine } from './ports'

const WATCH_WAIT_MS = 100
const RETRY_MS = [1000, 2000, 4000, 8000]

/** One lifetime per settings path. Only the settings queue calls read(). */
export class SettingsWatch {
  private current?: { handle: FSWatcher, dev: bigint, ino: bigint }
  private waiting?: ReturnType<typeof setTimeout>
  private retry?: ReturnType<typeof setTimeout>
  private attempts = 0
  private stopped = false
  private revision = 0

  constructor(
    private readonly file: SettingsPath,
    private readonly reread: () => void,
    private readonly touched: () => void,
    private readonly logger: Logger,
  ) {}

  private detach(): void {
    this.revision++
    const previous = this.current
    this.current = undefined
    previous?.handle.close()
    clearTimeout(this.waiting)
  }

  stop(): void {
    this.stopped = true
    this.detach()
    clearTimeout(this.retry)
  }

  /** A new handoff or opening the panel can recover even after the last automatic attempt. */
  resume(): void {
    if (!this.retry)
      this.attempts = 0
  }

  private recover(reason: 'directory' | 'register' | 'closed' | 'read'): void {
    if (reason !== 'read')
      this.detach()
    if (this.stopped || this.retry || this.attempts > RETRY_MS.length)
      return
    const delay = RETRY_MS[this.attempts++]
    this.logger.warn(logLine('settings-watch-failed', { reason, retry: delay ?? 'paused' }))
    if (delay === undefined)
      return
    this.retry = setTimeout(() => {
      this.retry = undefined
      this.reread()
    }, delay)
  }

  async read(source: SettingsSource): Promise<Values | undefined> {
    if (!await this.ensure())
      return
    // A notification during a read invalidates its result. Try once more
    // for the waiting panel, then leave a burst to the debounced callback.
    for (let pass = 0; pass < 2; pass++) {
      const revision = this.revision
      const all = await readSettings(this.file, source)
      if (this.stopped)
        return
      if (revision !== this.revision)
        continue
      if (!all)
        this.recover('read')
      else if (this.current && this.retry) {
        clearTimeout(this.retry)
        this.retry = undefined
        this.attempts = 0
      }
      return all
    }
  }

  /** A directory watch can silently stay on a renamed inode. Check on reads, never by polling. */
  private async ensure(): Promise<boolean> {
    const folder = dirname(this.file.path)
    const info = await stat(folder, { bigint: true }).catch(() => undefined)
    if (this.stopped)
      return false
    if (!info?.isDirectory()) {
      this.recover('directory')
      return false
    }
    const { dev, ino } = info
    if (this.current && (this.current.dev !== dev || this.current.ino !== ino)) {
      this.detach()
      this.attempts = 0
    }
    if (!this.current && !this.retry && this.attempts <= RETRY_MS.length) {
      try {
        const handle = watch(folder, (_event, name) => {
          if (this.current?.handle !== handle)
            return
          if (name === null || ALL_SYNC_FILES.includes(name))
            this.touched()
          if (name !== null && name !== basename(folder) && name !== basename(this.file.path)
            && !(this.file.read && name === basename(this.file.read)) && !MENU_FILES.includes(name))
            return
          this.attempts = 0
          this.revision++
          clearTimeout(this.waiting)
          this.waiting = setTimeout(this.reread, WATCH_WAIT_MS)
        })
        this.current = { handle, dev, ino }
        const opened = Date.now()
        const lost = () => {
          if (this.current?.handle !== handle)
            return
          // A stable watch gets a fresh budget. Opening and immediately
          // closing a watch must not restart the sequence forever.
          if (Date.now() - opened >= 30_000)
            this.attempts = 0
          this.recover('closed')
        }
        handle.on('error', lost)
        handle.on('close', lost)
      }
      catch {
        this.recover('register')
      }
    }
    // A failed watch does not make a readable file unusable.
    return true
  }
}

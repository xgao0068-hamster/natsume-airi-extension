/**
 * Keeps one main layer, and the way back to it when it stopped itself.
 *
 * A layer that gives up closes all that it has, the control socket too, so nothing can ask it to come back.
 * This file then listens on a socket of its own and says so with a notification of the system. `show` is the
 * only command that does something there: it starts a new layer, with its failure counts at zero.
 *
 * The socket is not `natsume.sock`: Hammerspoon takes back what was moved here as long as nothing answers
 * there.
 */
import type { ControlSocket } from './control-socket'
import type { MainLayerDeps, StartResult } from './main-layer'
import type { TimerHandle } from './ports'

import { openControlSocket } from './control-socket'
import { createGuard } from './guard'
import { MainLayer } from './main-layer'
import { errorName, logLine } from './ports'
import { STOPPED_NO_WAKE_NOTICE, STOPPED_NOTICE } from './stop-notices'

export type HostDeps = MainLayerDeps & {
  /** The socket for `show` while the layer is stopped. */
  wakeSocketPath: string
}

export class LayerHost {
  private readonly guard
  private layer: MainLayer | undefined
  private wake: ControlSocket | undefined
  private opening: Promise<void> | undefined
  private wakeTimer: TimerHandle | undefined
  private stopQuitWatch: (() => void) | undefined
  private disposing: Promise<void> | undefined
  private disposed = false

  constructor(private readonly deps: HostDeps) {
    this.guard = createGuard({ clock: deps.clock, logger: deps.logger })
  }

  start(): Promise<StartResult> {
    this.layer = new MainLayer({
      ...this.deps,
      onGaveUp: (tell) => {
        this.opening = this.standBy(tell).catch((error) => {
          this.deps.logger.warn(logLine('standby-failed', { error: errorName(error) }))
        })
      },
    })
    return this.layer.start()
  }

  /** Stops the layer and the way back. It does not tell anything: this is a stop from outside. */
  dispose(): Promise<void> {
    this.disposing ??= this.stop()
    return this.disposing
  }

  private async stop(): Promise<void> {
    this.disposed = true
    if (this.wakeTimer !== undefined)
      this.deps.clock.clearTimeout(this.wakeTimer)
    this.wakeTimer = undefined
    await this.layer?.dispose()
    await this.opening
    await this.closeWake()
  }

  private async standBy(tell: boolean): Promise<void> {
    if (this.disposed)
      return
    this.stopQuitWatch = this.deps.onQuit?.(() => {
      void this.dispose()
    })
    const open = this.deps.openControl ?? openControlSocket
    const result = await open({
      path: this.deps.wakeSocketPath,
      logger: this.deps.logger,
      guard: this.guard,
      onCommand: (command) => {
        if (command.type !== 'show' || this.disposed)
          return false
        // Not at once: the answer goes out before the socket closes.
        this.wakeTimer ??= this.deps.clock.setTimeout(this.guard('wake', () => this.revive()), 0)
        return true
      },
    })
    // A stop from outside came while the socket opened.
    if (this.disposed) {
      if (result.ok)
        await result.socket.close()
      return
    }
    if (result.ok)
      this.wake = result.socket
    if (tell)
      this.deps.notify?.(result.ok ? STOPPED_NOTICE : STOPPED_NO_WAKE_NOTICE)
  }

  private async revive(): Promise<void> {
    this.wakeTimer = undefined
    await this.closeWake()
    if (this.disposed)
      return
    this.deps.logger.info(logLine('extension-revived'))
    const result = await this.start()
    // She was asked to show. A setting that hid her before she stopped must not stand against that.
    if (result.started)
      this.layer?.show()
  }

  private async closeWake(): Promise<void> {
    this.stopQuitWatch?.()
    this.stopQuitWatch = undefined
    const wake = this.wake
    this.wake = undefined
    await wake?.close().catch(() => {})
  }
}

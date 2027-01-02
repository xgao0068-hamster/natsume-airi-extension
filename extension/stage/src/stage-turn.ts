import type { MultiAngle } from './multi-angle'

import type { Model, Loaded, Suite } from './stage-types'
import { errorCode } from './stage-types'
import { StageMask } from './stage-mask'

import { isGesture } from '../../shared/performances'
import { AIR_BLINK_MS, wantedBodyPose } from './air-pose'
import { QUICK_LEAD_MS, showOnly, swapWeight, TURN_LEAD_MS } from './crossfade'
import { SWAP_SINK } from './gesture'
import { headLimits, sharesPlace } from './handover'
import { turnKick } from './hair-swing'
import { isCurrentAngleTurn, runAngleTurn } from './multi-angle'
import { isAirPose } from './pose'
import { sleeveTiming, sleeveTransition } from './sleeves'

/**
 * The layer of `StageScene` that changes what shows: the turn between directions and the change of pose.
 */

/** Two turns this near to each other are a fast turn, as in a spin. */
const fastTurnMs = 350

export abstract class StageTurn extends StageMask {
  /** Loads one direction. `StageScene` has it: a load waits for frames, which are asked for in its file only. */
  protected abstract loadAngle(suite: Suite, angle: MultiAngle, generation: number, atOnce?: boolean): Promise<Loaded | undefined>

  private switchedAt = Number.NEGATIVE_INFINITY

  // ---------------------------------------------------------------------------
  // The turn between directions
  // ---------------------------------------------------------------------------

  /**
   * Turns her to a yaw, in degrees. The scene picks the direction and cuts to it. The carried pose and the
   * sit pose have the front only, so the yaw is kept for the moment she stands again.
   */
  setYaw(yawDeg: number): void {
    if (this.destroyed)
      return
    this.bodyTurn.set(yawDeg)
    this.turnToYaw()
    this.loop.wake()
  }

  /** The yaw that she shows: her side while she walks, else what an action asks for, else that of the body. */
  protected shownYaw(): number {
    return this.walkLook.yawDeg ?? this.actionYaw ?? this.bodyYaw()
  }

  protected turnToYaw(): void {
    const suite = this.suite
    if (!suite || this.destroyed)
      return
    const angle = suite.selector.update(this.shownYaw())
    // A gesture has the front only. When she turns away, it ends.
    if (angle.switchId !== 0) {
      this.performer.dropGesture(performance.now())
      this.actionTicket += 1
    }
    this.turnAfterHands = angle.switchId !== 0 && !!this.frame.hands && this.motion.state === 'standing'
    if (this.turnAfterHands)
      return
    if (this.wantedPose === 'standing' && angle !== this.shown?.angle)
      void this.showAngle(suite, angle)
  }

  /** Shows the model of the pose that the body asks for. A pose that is not loaded yet shows when its load ends. */
  protected async showWantedPose(): Promise<void> {
    const pose = this.wantedPose
    const suite = pose === 'standing' ? this.suite : this.otherSuites.get(pose)
    if (!suite || this.destroyed)
      return
    if (pose === 'standing') {
      const angle = suite.selector.update(this.shownYaw())
      if (angle !== this.shown?.angle)
        await this.showAngle(suite, angle)
      return
    }
    const angle = suite.manifest.angles[0]
    if (angle && angle !== this.shown?.angle)
      await this.showPoseAngle(suite, angle)
  }

  /** Shows the front of a pose that is not standing, after its model is loaded. */
  private async showPoseAngle(suite: Suite, angle: MultiAngle): Promise<void> {
    const generation = this.generation
    try {
      const loaded = await this.loadAngle(suite, angle, generation)
      // The scene is gone, or the body asked for another pose while the model loaded.
      if (!loaded || this.destroyed || generation !== this.generation || this.wantedPose !== suite.pose)
        return
      this.switchWhenPlaced(loaded)
    }
    catch (error) {
      // The pose stays as it is: she keeps the pose that she has, and the next change tries again.
      this.options.onFault(errorCode('pose-failed', error))
    }
  }

  /** Only a loaded model can start the blink. Repeated requests must not restart it. */
  private switchWhenPlaced(loaded: Loaded): void {
    if (this.awaiting?.loaded === loaded || this.shown === loaded)
      return
    const at = performance.now()
    const quick = this.thrown.active || at < this.quickFadeUntil || loaded.pose === 'carry' || this.shown?.pose === 'carry'
    const hidden = this.frame.swapping && (this.frame.body.dip ?? 0) >= SWAP_SINK
      && (isGesture(loaded.pose) || (this.shown && isGesture(this.shown.pose)))
    const lead = hidden ? 0 : quick ? QUICK_LEAD_MS : TURN_LEAD_MS
    this.sleeves = undefined
    this.awaiting = { loaded, at, lead }
    this.loop.wake()
  }

  /** Keep a full frame at the bottom even when a slow frame crosses the deadline. */
  protected easeHandover(deltaMs: number): void {
    const now = this.frameTime
    this.swapDown = swapWeight(now - this.swapAt, 0)
    const pending = this.awaiting
    if (pending) {
      const { loaded, at, lead } = pending
      const stale = this.wantedPose !== loaded.pose || (loaded.pose === 'standing' && this.suite?.selector.current !== loaded.angle)
      if (stale) {
        this.sleeves = undefined
        this.awaiting = undefined
      }
      else {
        const shown = this.shown
        if (shown && sleeveTransition(shown.pose, loaded.pose))
          this.sleeves ??= sleeveTiming(this.anchors?.sleeves, shown, loaded, lead, deltaMs)
        const since = now - at
        this.swapDown = swapWeight(Math.min(since, lead), lead)
        const cut = this.sleeves
        if (cut)
          cut.frame = Math.min(cut.steps, cut.frame + 1)
        const ready = since >= lead && (!cut || cut.frame >= cut.steps)
        if (ready && (!shown || !sharesPlace(shown.pose, shown.angle.switchId) || this.handover.fits(headLimits(loaded.pose)))) {
          this.awaiting = undefined
          this.swapAt = now
          this.switchTo(loaded)
        }
      }
    }
    else if (this.sleeves && ++this.sleeves.frame >= this.sleeves.steps + this.sleeves.rise) {
      this.sleeves = undefined
    }
    this.handover.ease(headLimits(this.wantedPose, this.shown?.pose), deltaMs)
  }

  /** Switch to a loaded model. The face and the action go on in the same frame. */
  private switchTo(loaded: Loaded): void {
    if (this.shown?.model === loaded.model)
      return
    // A change of the turn of a walk is no spin.
    const walkTurn = (this.walkView.walking || this.walkView.turning) && this.shown !== undefined && loaded.pose === 'standing'
      && (this.shown.pose === 'standing' || loaded.angle.switchId !== 0)
    if (this.shown?.pose === 'standing' && loaded.pose === 'standing') {
      const angle = turnKick(this.shown.angle.yawDeg, loaded.angle.yawDeg)
      this.hairSwing.kick(angle)
      this.clothSwing.turn(angle)
      this.soft.turn(angle)
      const now = performance.now()
      // The two quick steps of the turn of a walk are no spin.
      this.turnedFast = !walkTurn && now - this.switchedAt < fastTurnMs
      this.switchedAt = now
    }
    // She is picked up, or sits down: the cloth takes the weight of it.
    if (loaded.pose === 'carry' && this.shown && this.shown.pose !== 'carry' && this.soft.switches.touch && !this.calm) {
      this.hairSwing.drag()
      this.clothSwing.drop()
    }
    if (loaded.pose === 'sit' && this.shown && this.shown.pose !== 'sit')
      this.soft.sit()
    const from = this.shown?.pose
    if (from) {
      const now = performance.now()
      this.shifts.set(loaded.model, this.alignment.begin(this.anchors, from, loaded.pose, now))
      this.placeModel(loaded)
      this.blinkUntil = now + (isAirPose(from) || isAirPose(loaded.pose) ? AIR_BLINK_MS : 34)
    }
    const dropBefore = this.headDrop(from)
    this.shown = loaded
    // Her head went down or came up: the page places the bubble again, and tells where she is.
    if (this.headDrop(loaded.pose) !== dropBefore)
      this.options.onGeometry()
    this.cutTo(loaded.model)
  }

  private async showAngle(suite: Suite, angle: MultiAngle): Promise<void> {
    await runAngleTurn({
      suite,
      angle,
      scene: () => ({ generation: this.generation, suite: this.suite }),
      turn: () => this.turnToAngle(suite, angle),
      shownAngle: () => this.shown?.angle,
      onError: error => this.options.onFault(errorCode('turn-failed', error)),
    })
  }

  private async turnToAngle(suite: Suite, angle: MultiAngle): Promise<void> {
    const turn = { generation: this.generation, suite, angle }
    const loaded = await this.loadAngle(suite, angle, turn.generation)
    // The yaw moved on while the direction loaded, or the scene is gone.
    if (!loaded || !isCurrentAngleTurn(turn, { generation: this.generation, suite: this.suite, selected: suite.selector.current }))
      return
    // A direction of the standing pose is not shown while she is held or sits. It shows when she stands again.
    if (!this.shown || this.shown.model === loaded.model || this.wantedPose !== 'standing')
      return

    this.switchWhenPlaced(loaded)
  }

  /** Shows `incoming` in place of the model on the screen, which hands on what it showed last (`handover.ts`). */
  private cutTo(incoming: Model): void {
    this.handover.begin()
    showOnly(incoming, this.visibleModels())
    this.lastShapeAt = Number.NEGATIVE_INFINITY
    this.updateFrameRate()
  }

  /** The pose for the body and the gesture of this moment. */
  protected updateWantedPose(): void {
    const front = (this.suite?.selector.current.switchId ?? 0) === 0
    const pose = wantedBodyPose(this.motion.state, this.frame.gesture?.name, front, this.thrown)
    if (pose === this.wantedPose)
      return
    this.wantedPose = pose
    void this.showWantedPose()
  }
}

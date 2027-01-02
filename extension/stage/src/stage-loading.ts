import type { Renderer } from '@pixi/core'

import type { PoseDefinition } from './pose'

import type { GestureName } from '../../shared/performances'
import type { Loaded, Suite } from './stage-types'
import { errorCode } from './stage-types'
import { StageTurn } from './stage-turn'

import { GESTURE_NAMES, isGesture, kneesOf } from '../../shared/performances'
import { airInUse } from './air-pose'
import { createMultiAngleSelector, parseMultiAngleManifest } from './multi-angle'
import { ModelTextureResource } from './model-texture-resource'
import { AIR_POSE_IDS, anchorsUrl, POSES, PRELOAD_POSE_IDS, poseManifestUrl } from './pose'
import { parsePoseAnchors } from './pose-anchors'
import type { Unit } from './release'
import { toRelease, unitOf } from './release'
import { WALK_VIEW } from './walk-view'

/**
 * The layer of `StageScene` that loads and releases the models: the preload, the gestures, the poses of the air, and the
 * textures on the graphics card.
 */

export abstract class StageLoading extends StageTurn {
  private airLoading = false

  // ---------------------------------------------------------------------------
  // Loading
  // ---------------------------------------------------------------------------

  /** Reads a JSON file of the install folder. */
  private readJson(url: string): Promise<unknown> {
    return new Promise<unknown>((resolve, reject) => {
      // `XMLHttpRequest` reads a file of the install folder. `fetch` does not read a `file:` URL.
      const request = new XMLHttpRequest()
      request.open('GET', url)
      request.responseType = 'json'
      request.onload = () => resolve(request.response)
      request.onerror = () => reject(new Error('json-unreadable'))
      request.send()
    })
  }

  private async openSuite(pose: PoseDefinition): Promise<Suite> {
    const manifestUrl = poseManifestUrl(pose, this.options.pageUrl)
    const manifest = parseMultiAngleManifest(await this.readJson(manifestUrl))
    return {
      pose: pose.id,
      manifestUrl,
      manifest,
      selector: createMultiAngleSelector(manifest),
      loaded: new Map(),
      loading: new Map(),
    }
  }

  protected async open(): Promise<void> {
    const suite = await this.openSuite(this.options.pose)
    this.suite = suite

    const generation = this.generation
    const first = suite.selector.update(this.bodyTurn.yawDeg)
    // Nothing is on the screen yet, so the first model waits for no frame.
    const loaded = await this.loadAngle(suite, first, generation, true)
    if (!loaded || this.destroyed)
      throw new Error('stage-destroyed')

    this.showFirst(loaded)
    // One frame at the first place gives the meshes their positions, so that the body can be measured.
    this.app.render()
    this.fitAndPlace()
    this.app.render()
    this.updateShape(true)
    void this.preloadAll(suite, generation)
  }

  private showFirst(loaded: Loaded): void {
    this.shown = loaded
    loaded.model.visible = true
    // Let the model run its first update, so that its meshes have their places before they are measured.
    loaded.model.update(16)
  }

  /**
   * Loads what is not loaded yet, one after another, so that a change of pose and a turn find their models ready:
   * the anchors, then the carried pose and the sit pose, then the other directions of the standing pose. A pose
   * is wanted first because she is picked up more often than she is turned.
   */
  private async preloadAll(suite: Suite, generation: number): Promise<void> {
    await this.preloadAnchors(generation)
    // First, so that the first walk turns through her three-quarter directions.
    await this.preloadWalkAngles(suite, generation)
    for (const id of PRELOAD_POSE_IDS) {
      if (this.destroyed || generation !== this.generation)
        return
      try {
        const other = await this.openSuite(POSES[id])
        if (this.destroyed || generation !== this.generation)
          return
        this.otherSuites.set(id, other)
        await this.preloadAngles(other, generation)
      }
      catch (error) {
        // A pose that did not load is shown as the standing pose, and loads again when it is wanted.
        this.options.onFault(errorCode('pose-preload-failed', error))
      }
    }
    await this.preloadAngles(suite, generation)
    // Last, so that they take nothing from the start or from a turn. Until one is there, its action plays without it.
    for (const name of GESTURE_NAMES) {
      if (this.destroyed || generation !== this.generation)
        return
      if (kneesOf(name))
        await this.loadGesture(name)
    }
  }

  /**
   * The directions of a walk, the three-quarter ones first. Her step is told to the body only after them, so that
   * her window does not set off while the front still shows. A direction that did not load does not hold it back.
   */
  private async preloadWalkAngles(suite: Suite, generation: number): Promise<void> {
    const angles = suite.manifest.angles
      .filter(angle => angle.yawDeg !== 0 && Math.abs(angle.yawDeg) <= WALK_VIEW.yawDeg)
      .sort((a, b) => Math.abs(a.yawDeg) - Math.abs(b.yawDeg))
    for (const angle of angles) {
      if (this.destroyed || generation !== this.generation)
        return
      try {
        await this.loadAngle(suite, angle, generation)
      }
      catch (error) {
        this.options.onFault(errorCode('preload-failed', error))
      }
    }
    if (this.destroyed || generation !== this.generation)
      return
    this.walkReady = true
    this.options.onGeometry()
  }

  private async preloadAngles(suite: Suite, generation: number): Promise<void> {
    for (const angle of suite.manifest.angles) {
      if (this.destroyed || generation !== this.generation)
        return
      try {
        await this.loadAngle(suite, angle, generation)
      }
      catch (error) {
        // A direction that did not load loads again on its first turn.
        this.options.onFault(errorCode('preload-failed', error))
      }
    }
    // A pose that was asked for while it loaded shows now.
    if (suite.pose === this.wantedPose && suite.pose !== 'standing')
      void this.showWantedPose()
  }

  /** Whether every texture of a model is on the graphics card. */
  protected onCard(loaded: Loaded): boolean {
    const { CONTEXT_UID } = this.app.renderer as Renderer
    return loaded.model.textures.every(texture => texture.baseTexture._glTextures[CONTEXT_UID] !== undefined)
  }

  /**
   * Gives the textures of a model to the graphics card, one in a step. A model that is hidden is not drawn, so its
   * texture would go up at its first frame, and the change of pose would stop for that upload.
   */
  protected async upload(loaded: Loaded, pause: () => Promise<void>): Promise<void> {
    try {
      for (const texture of loaded.model.textures) {
        await pause()
        if (this.destroyed)
          return
        const renderer = this.app.renderer as Renderer
        const base = texture.baseTexture
        if (base._glTextures[renderer.CONTEXT_UID])
          continue
        if (base.resource instanceof ModelTextureResource)
          await base.resource.store.load()
        renderer.texture.bind(base, 0)
      }
    }
    catch (error) {
      this.options.onFault(errorCode('warm-up-failed', error))
    }
  }

  /** Reads the anchors of the poses and works out where they are in the window. Without them the poses show at the standing place. */
  private async preloadAnchors(generation: number): Promise<void> {
    try {
      const anchors = parsePoseAnchors(await this.readJson(anchorsUrl(this.options.pageUrl)))
      if (this.destroyed || generation !== this.generation)
        return
      this.anchors = anchors
      this.updateFaceRegion()
      this.placeAll()
      this.updateGeometry()
    }
    catch (error) {
      this.options.onFault(errorCode('anchors-failed', error))
    }
  }

  // ---------------------------------------------------------------------------
  // Gestures
  // ---------------------------------------------------------------------------

  /** Loads the suite of a gesture, hidden. A gesture that did not load shows as its move of the head only. */
  protected loadGesture(name: GestureName): Promise<void> {
    const pending = this.gestureLoads.get(name)
    if (pending)
      return pending
    const generation = this.generation
    const load = (async () => {
      try {
        const suite = this.otherSuites.get(name) ?? await this.openSuite(POSES[name])
        if (this.destroyed || generation !== this.generation)
          return
        this.otherSuites.set(name, suite)
        await this.loadAngle(suite, suite.manifest.angles[0]!, generation)
      }
      catch (error) {
        this.options.onFault(errorCode('gesture-failed', error))
      }
      finally {
        this.gestureLoads.delete(name)
      }
    })()
    this.gestureLoads.set(name, load)
    return load
  }

  // ---------------------------------------------------------------------------
  // The poses of the air
  // ---------------------------------------------------------------------------

  protected airReady(): boolean {
    return AIR_POSE_IDS.every(id => (this.otherSuites.get(id)?.loaded.size ?? 0) > 0)
  }

  /**
   * Loads the three models of the air, hidden, one after another, as she is picked up. A flight that starts before
   * they are all there, or after one failed, goes with the make-do pose. The next time she is picked up tries again.
   */
  protected async loadAir(): Promise<void> {
    if (this.airLoading || this.airReady())
      return
    this.airLoading = true
    const generation = this.generation
    try {
      for (const id of AIR_POSE_IDS) {
        const suite = this.otherSuites.get(id) ?? await this.openSuite(POSES[id])
        if (this.destroyed || generation !== this.generation)
          return
        this.otherSuites.set(id, suite)
        await this.loadAngle(suite, suite.manifest.angles[0]!, generation)
      }
    }
    catch (error) {
      this.options.onFault(errorCode('air-failed', error))
    }
    finally {
      this.airLoading = false
    }
  }

  // ---------------------------------------------------------------------------
  // Release
  // ---------------------------------------------------------------------------

  /** Lets go of what was off the screen long enough. The rule and its table are in `release.ts`. */
  protected releaseIdle(): void {
    const now = performance.now()
    const held = new Map<Unit, { models: Loaded[], inUse: boolean }>()
    for (const loaded of this.allLoaded()) {
      const name = unitOf(loaded.pose, loaded.angle.yawDeg)
      if (name === undefined || (name === 'air' && this.airLoading) || (isGesture(loaded.pose) && this.gestureLoads.has(loaded.pose)))
        continue
      const entry = held.get(name) ?? { models: [], inUse: false }
      held.set(name, entry)
      entry.models.push(loaded)
      // A model that is hidden is still in use while the pose or the direction that it shows is wanted.
      entry.inUse ||= loaded.model.visible || loaded === this.shown || loaded === this.awaiting?.loaded
        || (loaded.pose === this.wantedPose && (loaded.pose !== 'standing' || loaded.angle === this.suite?.selector.current))
    }
    const air = held.get('air')
    if (air)
      air.inUse = airInUse(this.motion.state, this.thrown, this.wantedPose, air.inUse)
    const idle: Array<{ name: Unit, usedAt: number }> = []
    for (const [name, { inUse }] of held) {
      // The first sight of one counts as a use, so that its time off the screen runs from then.
      if (inUse || !this.usedAt.has(name))
        this.usedAt.set(name, now)
      if (!inUse)
        idle.push({ name, usedAt: this.usedAt.get(name)! })
    }
    for (const name of toRelease(idle, now, this.gestureLoads.size > 0)) {
      const { models } = held.get(name)!
      if (name !== 'air' && !isGesture(name)) {
        // The model stays, and `loadAngle` uploads its textures again before it shows.
        for (const { model } of models) {
          for (const texture of model.textures)
            texture.baseTexture.dispose()
        }
        continue
      }
      for (const { model, pose } of models) {
        this.figure.removeChild(model)
        model.destroy({ children: true, texture: true, baseTexture: true })
        this.otherSuites.delete(pose)
      }
      this.usedAt.delete(name)
    }
  }
}

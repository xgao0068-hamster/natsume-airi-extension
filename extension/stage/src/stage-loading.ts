import type { Renderer } from '@pixi/core'

import type { PoseDefinition } from './pose'

import type { GestureName } from '../../shared/performances'
import type { Loaded, Suite } from './stage-types'
import { errorCode } from './stage-types'
import { StageTurn } from './stage-turn'

import { GESTURE_NAMES, kneesOf } from '../../shared/performances'
import { AIR_KEEP_MS, airInUse } from './air-pose'
import { gesturesToRelease } from './gesture'
import { createMultiAngleSelector, parseMultiAngleManifest } from './multi-angle'
import { ModelTextureResource } from './model-texture-resource'
import { AIR_POSE_IDS, anchorsUrl, POSES, PRELOAD_POSE_IDS, poseManifestUrl } from './pose'
import { parsePoseAnchors } from './pose-anchors'
import { WALK_VIEW } from './walk-view'

/**
 * The layer of `StageScene` that loads and releases the models: the preload, the gestures, the poses of the air, and the
 * textures on the graphics card.
 */

export abstract class StageLoading extends StageTurn {
  private airLoading = false
  private airUsedAt = Number.NEGATIVE_INFINITY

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

  /**
   * Her three-quarter directions stay on the card, so that a walk after a long rest turns through them at once.
   * Her sides go up again while a three-quarter one shows.
   */
  protected keepTurnModels(): void {
    const { count } = (this.app.renderer as Renderer).textureGC
    for (const { angle, model } of this.suite?.loaded.values() ?? []) {
      if (Math.abs(angle.yawDeg) !== WALK_VIEW.turnStepDeg)
        continue
      for (const texture of model.textures)
        texture.baseTexture.touched = count
    }
  }

  /** While she is away from standing, the standing front stays on the card: she comes back to it in a move. */
  protected keepStanding(): void {
    const { state } = this.motion
    const front = this.suite?.loaded.get(0)
    if (!front || state === 'standing' || state === 'sitting')
      return
    const { count } = (this.app.renderer as Renderer).textureGC
    for (const texture of front.model.textures)
      texture.baseTexture.touched = count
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
        const loaded = await this.loadAngle(suite, suite.manifest.angles[0]!, generation)
        if (loaded)
          this.gestureUsedAt.set(name, performance.now())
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
      this.airUsedAt = performance.now()
    }
  }

  /** Releases the models of the air a while after she is back on her feet, so that they cost nothing at rest. */
  protected releaseAir(): void {
    if (this.airLoading)
      return
    const suites = AIR_POSE_IDS.flatMap(id => this.otherSuites.get(id) ?? [])
    if (suites.length === 0)
      return
    const now = performance.now()
    for (const suite of suites)
      this.keepTextures(suite)
    const visible = suites.some(suite => [...suite.loaded.values()].some(loaded => loaded.model.visible))
    if (airInUse(this.motion.state, this.thrown, this.wantedPose, visible)) {
      this.airUsedAt = now
      return
    }
    if (now - this.airUsedAt < AIR_KEEP_MS)
      return
    for (const suite of suites) {
      for (const { model } of suite.loaded.values()) {
        this.figure.removeChild(model)
        model.destroy({ children: true, texture: true, baseTexture: true })
      }
      this.otherSuites.delete(suite.pose)
    }
  }

  /** Releases the gestures that were not on the screen for a while, and all but the last one that is off it. */
  protected releaseGestures(): void {
    const now = performance.now()
    const idle: Array<{ name: GestureName, usedAt: number }> = []
    for (const name of GESTURE_NAMES) {
      const suite = this.otherSuites.get(name)
      if (!suite || this.gestureLoads.has(name))
        continue
      const inUse = this.wantedPose === name || this.shown?.pose === name
        || [...suite.loaded.values()].some(loaded => loaded.model.visible)
      if (kneesOf(name))
        this.keepTextures(suite)
      if (inUse)
        this.gestureUsedAt.set(name, now)
      else
        idle.push({ name, usedAt: this.gestureUsedAt.get(name) ?? now })
    }
    for (const name of gesturesToRelease(idle, now, this.gestureLoads.size > 0)) {
      for (const { model } of this.otherSuites.get(name)!.loaded.values()) {
        this.figure.removeChild(model)
        model.destroy({ children: true, texture: true, baseTexture: true })
      }
      this.otherSuites.delete(name)
      this.gestureUsedAt.delete(name)
    }
  }

  /**
   * Holds the textures of a model that stays on the graphics card. Pixi takes off those that were not drawn
   * for a while, and the upload at the next draw would make her late.
   */
  private keepTextures(suite: Suite): void {
    const { count } = (this.app.renderer as Renderer).textureGC
    for (const { model } of suite.loaded.values()) {
      for (const texture of model.textures)
        texture.baseTexture.touched = count
    }
  }
}

/**
 * Gives the textures of her models to Pixi as bitmaps (see `model-texture.ts`). The Live2D library asks Pixi for a
 * texture by its address, and Pixi asks its list of resources which one reads that address. This one is in the
 * list for the files of her models. It needs a browser and WebGL, so it has no test.
 */

import type { BaseTexture, GLTexture, Renderer } from '@pixi/core'
import type { TextureStore, TextureTools } from './model-texture'

import { ALPHA_MODES } from '@pixi/constants'
import { INSTALLED, Resource } from '@pixi/core'

import { createTextureStore } from './model-texture'

const MODEL_TEXTURE = /\/models\/natsume\/[^?#]+\.png$/

let fault: (error: unknown) => void = () => {}

const tools: TextureTools = {
  read: url => new Promise<Blob>((resolve, reject) => {
    // As for the JSON files: `fetch` does not read a `file:` address.
    const request = new XMLHttpRequest()
    request.open('GET', url)
    request.responseType = 'blob'
    request.onload = () => {
      if (request.status >= 400)
        reject(new Error('texture-unreadable'))
      else
        resolve(request.response as Blob)
    }
    request.onerror = () => reject(new Error('texture-unreadable'))
    request.send()
  }),
  decode: (blob, options) => createImageBitmap(blob, options),
  image: url => new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('texture-unreadable'))
    image.src = url
  }),
  onFault: error => fault(error),
}

export class ModelTextureResource extends Resource {
  static override test(source: unknown): boolean {
    return typeof source === 'string' && MODEL_TEXTURE.test(source)
  }

  readonly store: TextureStore

  constructor(url: string) {
    super()
    this.store = createTextureStore(url, tools)
  }

  override async load(): Promise<Resource> {
    const { width, height } = await this.store.load(true)
    if (!this.destroyed)
      this.resize(width, height)
    return this
  }

  override upload(renderer: Renderer, baseTexture: BaseTexture, glTexture: GLTexture): boolean {
    const source = this.store.source
    if (!source) {
      // The card lost the texture after its bitmap was closed, as when the context is lost.
      void this.restore(baseTexture)
      return false
    }
    const { gl } = renderer
    // For an image. A bitmap was made with its alpha and takes no setting.
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, baseTexture.alphaMode === ALPHA_MODES.UNPACK)
    glTexture.width = baseTexture.realWidth
    glTexture.height = baseTexture.realHeight
    gl.texImage2D(baseTexture.target as number, 0, glTexture.internalFormat, baseTexture.format as number, glTexture.type, source as TexImageSource)
    this.store.uploaded()
    return true
  }

  override dispose(): void {
    this.store.dispose()
  }

  /** Decodes the picture again, and has the texture uploaded at its next draw. */
  private async restore(baseTexture: BaseTexture): Promise<void> {
    try {
      await this.store.load()
      if (!this.destroyed)
        baseTexture.dispose()
    }
    catch (error) {
      fault(error)
    }
  }
}

/** Has Pixi read the textures of her models as bitmaps. Without bitmaps it reads them as before. */
export function installModelTextures(onFault: (error: unknown) => void): void {
  fault = onFault
  if (typeof createImageBitmap === 'function' && !INSTALLED.includes(ModelTextureResource))
    INSTALLED.push(ModelTextureResource)
}

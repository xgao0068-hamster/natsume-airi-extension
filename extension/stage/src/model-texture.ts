/**
 * The pictures of one texture of a model (PRO-1293). A texture of 4096 by 4096 that the page decodes when it is
 * first drawn or read stops her for a tenth of a second or more. So it is decoded as an `ImageBitmap`, away from
 * the thread that draws: one whole, for the graphics card, and a small one that the clothes in the hair are
 * measured on. The whole one takes 64 MB and is closed as soon as it is on the card. When the card loses it, it is
 * decoded again. Where a bitmap cannot be had, the texture loads as an image, as before.
 *
 * It does not touch Pixi or the page, so a test can run it. `model-texture-resource.ts` gives it both.
 */

/** A picture with a size: a bitmap, or an image of the page. */
export interface Picture {
  width: number
  height: number
}

export interface Bitmap extends Picture {
  close: () => void
}

/** What the store needs of the page. */
export interface TextureTools {
  /** The bytes of a file of the install folder. */
  read: (url: string) => Promise<Blob>
  decode: (blob: Blob, options: ImageBitmapOptions) => Promise<Bitmap>
  /** The way without bitmaps. */
  image: (url: string) => Promise<Picture>
  onFault: (error: unknown) => void
}

/**
 * As the upload of an image makes it: the colors times the alpha. A bitmap takes no settings of the upload, so it
 * is said here. The pictures of her models carry no color profile, and are not turned over.
 */
export const WHOLE_BITMAP: ImageBitmapOptions = Object.freeze({ premultiplyAlpha: 'premultiply' })
/** The small picture that is measured. The rules of the measure were set at this width. */
export const SMALL_BITMAP: ImageBitmapOptions = Object.freeze({ resizeWidth: 1024, resizeQuality: 'high' })

/** A picture to measure, and what the caller says when it is done with it. */
export interface Measured {
  picture: Picture
  done: () => void
}

export type TextureStore = ReturnType<typeof createTextureStore>

export function createTextureStore(url: string, tools: TextureTools) {
  let whole: Bitmap | undefined
  let small: Bitmap | undefined
  let image: Picture | undefined
  let loading: Promise<Picture> | undefined
  let disposed = false

  async function fallBack(error: unknown): Promise<Picture> {
    tools.onFault(error)
    image ??= await tools.image(url)
    return image
  }

  /** Decodes the whole picture, and the small one with it at the first load. */
  async function decode(measure: boolean): Promise<Picture> {
    let results: Array<PromiseSettledResult<Bitmap | undefined>>
    try {
      const blob = await tools.read(url)
      results = await Promise.allSettled([tools.decode(blob, WHOLE_BITMAP), measure ? tools.decode(blob, SMALL_BITMAP) : Promise.resolve(undefined)])
    }
    catch (error) {
      return fallBack(error)
    }
    const [first, second] = results
    if (disposed || first.status === 'rejected' || second.status === 'rejected') {
      for (const result of results) {
        if (result.status === 'fulfilled')
          result.value?.close()
      }
      const failed = results.find(result => result.status === 'rejected')
      if (disposed || !failed)
        throw new Error('texture-released')
      return fallBack(failed.reason)
    }
    const full = first.value!
    whole = full
    small?.close()
    small = second.value
    return { width: full.width, height: full.height }
  }

  return {
    url,

    /** Makes the picture to upload ready, and resolves with its size. `measure` makes the small one too. */
    load(measure = false): Promise<Picture> {
      const ready = whole ?? image
      if (ready)
        return Promise.resolve({ width: ready.width, height: ready.height })
      loading ??= decode(measure).finally(() => {
        loading = undefined
      })
      return loading
    },

    /** What to upload, or `undefined` after its upload, until `load` made it again. */
    get source(): Picture | undefined {
      return whole ?? image
    },

    /** The picture is on the graphics card. */
    uploaded(): void {
      whole?.close()
      whole = undefined
    },

    /** The picture to measure the clothes on. */
    async measure(): Promise<Measured> {
      const kept = (picture: Picture): Measured => ({ picture, done: () => {} })
      const closed = (bitmap: Bitmap): Measured => ({ picture: bitmap, done: () => bitmap.close() })
      if (image)
        return kept(image)
      const ready = small
      if (ready) {
        small = undefined
        return closed(ready)
      }
      try {
        return closed(await tools.decode(await tools.read(url), SMALL_BITMAP))
      }
      catch (error) {
        return kept(await fallBack(error))
      }
    },

    dispose(): void {
      disposed = true
      whole?.close()
      small?.close()
      whole = undefined
      small = undefined
      image = undefined
    },
  }
}

/** The pictures of a texture (PRO-1293), with a page of its own that counts what is decoded and what is closed. */
import type { TextureTools } from './model-texture'

import { describe, expect, it, vi } from 'vitest'

import { createTextureStore, SMALL_BITMAP, WHOLE_BITMAP } from './model-texture'

/** A page that reads and decodes. `fails` names what does not work. */
function page(fails: { read?: boolean, decode?: ImageBitmapOptions, image?: boolean } = {}) {
  const made: Array<{ width: number, height: number, options: ImageBitmapOptions, close: ReturnType<typeof vi.fn<() => void>> }> = []
  const image = { width: 4096, height: 4096 }
  const tools = {
    read: vi.fn<TextureTools['read']>(async () => {
      if (fails.read)
        throw new Error('unreadable')
      return new Blob()
    }),
    decode: vi.fn<TextureTools['decode']>(async (_, options) => {
      if (options === fails.decode)
        throw new Error('undecodable')
      const side = options.resizeWidth ?? 4096
      const bitmap = { width: side, height: side, options, close: vi.fn<() => void>() }
      made.push(bitmap)
      return bitmap
    }),
    image: vi.fn<TextureTools['image']>(async () => {
      if (fails.image)
        throw new Error('no-image')
      return image
    }),
    onFault: vi.fn<TextureTools['onFault']>(),
  }
  return { tools, made, image, store: createTextureStore('models/natsume/a/texture_00.png', tools) }
}

describe('a texture as bitmaps', () => {
  it('reads the file once for a whole one, with its alpha as an upload would give it, and a small one', async () => {
    const { tools, made, store } = page()
    await expect(store.load(true)).resolves.toEqual({ width: 4096, height: 4096 })
    expect(tools.read).toHaveBeenCalledTimes(1)
    expect(made.map(bitmap => bitmap.options)).toEqual([WHOLE_BITMAP, SMALL_BITMAP])
    expect(WHOLE_BITMAP).toEqual({ premultiplyAlpha: 'premultiply' })
    expect(store.source).toBe(made[0])
    expect(tools.image).not.toHaveBeenCalled()
  })

  it('closes the whole one as soon as it is uploaded, and decodes it again when the card lost it', async () => {
    const { made, store } = page()
    await store.load()
    expect(made[0]!.close).not.toHaveBeenCalled()
    store.uploaded()
    expect(made[0]!.close).toHaveBeenCalledTimes(1)
    expect(store.source).toBeUndefined()
    const again = store.load()
    expect(store.load()).toBe(again)
    await again
    expect(made).toHaveLength(2)
    expect(store.source).toBe(made[1])
  })

  it('closes the small one after it was measured, and makes another for another measure', async () => {
    const { made, store } = page()
    await store.load(true)
    const first = await store.measure()
    expect(first.picture).toBe(made[1])
    expect(made).toHaveLength(2)
    first.done()
    expect(made[1]!.close).toHaveBeenCalledTimes(1)
    const second = await store.measure()
    expect(second.picture).toBe(made[2])
    second.done()
    expect(made[2]!.close).toHaveBeenCalledTimes(1)
    expect(made[0]!.close).not.toHaveBeenCalled()
  })

  it('leaves nothing open when it is let go, also in the middle of a load', async () => {
    const loaded = page()
    await loaded.store.load(true)
    loaded.store.dispose()
    expect(loaded.made.map(bitmap => bitmap.close.mock.calls.length)).toEqual([1, 1])
    expect(loaded.store.source).toBeUndefined()

    const loading = page()
    const load = loading.store.load(true)
    loading.store.dispose()
    await expect(load).rejects.toThrow('texture-released')
    expect(loading.made.map(bitmap => bitmap.close.mock.calls.length)).toEqual([1, 1])
  })
})

describe('a texture without bitmaps', () => {
  it.each([
    ['the file cannot be read as bytes', { read: true }],
    ['the whole one does not decode', { decode: WHOLE_BITMAP }],
    ['the small one does not decode', { decode: SMALL_BITMAP }],
  ])('loads as an image, as before, when %s', async (_, fails) => {
    const { tools, made, image, store } = page(fails)
    await expect(store.load(true)).resolves.toEqual({ width: 4096, height: 4096 })
    expect(store.source).toBe(image)
    expect(tools.onFault).toHaveBeenCalledTimes(1)
    // The one of the two that did decode is not kept.
    for (const bitmap of made)
      expect(bitmap.close).toHaveBeenCalledTimes(1)
    // The image stays for the next upload, and for the measure.
    store.uploaded()
    expect(store.source).toBe(image)
    const measured = await store.measure()
    expect(measured.picture).toBe(image)
    measured.done()
  })

  it('fails as before when the image cannot be had either', async () => {
    const { store } = page({ read: true, image: true })
    await expect(store.load(true)).rejects.toThrow('no-image')
    expect(store.source).toBeUndefined()
  })
})

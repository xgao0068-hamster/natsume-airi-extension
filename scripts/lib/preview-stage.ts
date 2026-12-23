/**
 * The server of the offline preview of the stage. It is a tool for development and no part of the extension.
 *
 * A browser does not let a page of a `file:` URL read the model files, so the preview is served over
 * the loopback address. The Cubism Core stays where the official app has it: the server reads it into
 * memory and never writes it anywhere.
 */

import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'

export interface PreviewOptions {
  repoRoot: string
  /** The bundled script of the stage page. */
  stageScript: string
  /** The bundled script of the preview page. */
  previewScript: string
  /** The Cubism Core. */
  core: Buffer
}

const types: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
}

const CORE_TAG = '<script src="../vendor/live2dcubismcore.min.js"></script>'

/** The stage page with the stand-in of the preload script before every other script. */
export function previewStagePage(html: string): string {
  if (!html.includes(CORE_TAG))
    throw new Error('The stage page has no script tag of the Cubism Core.')
  return html.replace(CORE_TAG, `<script src="bridge.js"></script>\n${CORE_TAG}`)
}

/** The file of a path under `/stage/models/`, or `undefined` for a path that leaves the folder. */
export function modelFile(repoRoot: string, path: string): string | undefined {
  const root = join(repoRoot, 'extension', 'stage', 'models')
  const file = normalize(join(root, path))
  return file.startsWith(`${root}${sep}`) ? file : undefined
}

export function createPreviewServer(options: PreviewOptions): Server {
  const stage = join(options.repoRoot, 'extension', 'stage')
  const files: Readonly<Record<string, string>> = {
    '/': join(stage, 'preview', 'index.html'),
    '/preview.css': join(stage, 'preview', 'preview.css'),
    '/preview.js': options.previewScript,
    '/stage/bridge.js': join(stage, 'preview', 'bridge.js'),
    '/stage/stage.css': join(stage, 'stage.css'),
    '/stage/stage.js': options.stageScript,
  }

  async function answer(path: string): Promise<{ type: string, body: Buffer | string } | undefined> {
    if (path === '/vendor/live2dcubismcore.min.js')
      return { type: types['.js']!, body: options.core }
    if (path === '/stage/index.html')
      return { type: types['.html']!, body: previewStagePage(await readFile(join(stage, 'index.html'), 'utf8')) }
    const models = '/stage/models/'
    const file = path.startsWith(models)
      ? modelFile(options.repoRoot, path.slice(models.length))
      : Object.hasOwn(files, path) ? files[path] : undefined
    if (!file)
      return undefined
    return { type: types[extname(file)] ?? 'application/octet-stream', body: await readFile(file) }
  }

  return createServer((request, response) => {
    void (async () => {
      try {
        const found = await answer(decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname))
        if (!found) {
          response.writeHead(404).end()
          return
        }
        response.writeHead(200, { 'content-type': found.type, 'cache-control': 'no-store' }).end(found.body)
      }
      catch {
        response.writeHead(404).end()
      }
    })()
  })
}

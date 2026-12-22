import { app, BrowserWindow, session } from 'electron'
import { existsSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

import { findMissingMemories } from './memory_plan.mjs'

const version = '0.16.2'
const port = '16181'
const stateName = '.airi-migration-state'

function runInWindow(win, operation, argument, helper) {
  const source = helper ? helper.toString() : ''
  return win.webContents.executeJavaScript(`(() => {${source}; return (${operation})(${JSON.stringify(argument)})})()`)
}

async function waitForLeader() {
  const deadline = Date.now() + 25_000
  const bundledRoot = join(process.resourcesPath, 'app.asar', 'out', 'bundle', 'renderer')
  while (Date.now() < deadline) {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isLoading() || !win.webContents.getURL())
        continue
      const url = new URL(win.webContents.getURL())
      if (url.protocol !== 'file:' || url.searchParams.get('synced-leader') !== 'true')
        continue
      if (dirname(fileURLToPath(url)) !== bundledRoot)
        continue
      win.webContents.setBackgroundThrottling(false)
      const ready = await runInWindow(win, () => {
        const stores = document.querySelector('#app')?.__vue_app__?.config.globalProperties.$pinia?._s
        return Boolean(stores?.get('airi-card')?.ready && stores.get('auth')?.sessionRestored)
      }, null)
      if (ready)
        return { win, assets: join(bundledRoot, 'assets') }
    }
    await delay(100)
  }
  throw new Error('bridge')
}

// LaunchServices passes the loopback-only proxy settings to this process before
// Electron starts. This filter also prevents renderer requests to other hosts.
function restrictConnections(targetSession) {
  targetSession.webRequest.onBeforeRequest((request, respond) => {
    const url = new URL(request.url)
    const remote = ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol)
    const localChannel = url.hostname === 'localhost' || url.hostname === '127.0.0.1'
    respond({ cancel: remote && !(localChannel && url.port === port) })
  })
}

async function migrateMemory({ entries, apply, expected }) {
  const stores = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s
  const auth = stores.get('auth')
  const cards = stores.get('airi-card')
  const memory = stores.get('memory')

  if (auth.userId !== 'local' || auth.isAuthenticated || auth.hasCredentials)
    return { error: 'offline' }
  if (!memory || entries.some(entry => entry.persona && !cards.cards.has(entry.persona)))
    return { error: 'missing_card' }

  await memory.ready()
  const memoryDatabase = (await indexedDB.databases()).find(database => database.name === 'airi-memory')
  if (memoryDatabase) {
    const check = await new Promise((resolve) => {
      const request = indexedDB.open(memoryDatabase.name)
      request.onerror = () => resolve(false)
      request.onsuccess = () => {
        const database = request.result
        if (!database.objectStoreNames.contains('entries')) {
          database.close()
          resolve(false)
          return
        }
        const cursor = database.transaction('entries').objectStore('entries').openCursor()
        cursor.onerror = () => {
          database.close()
          resolve(false)
        }
        cursor.onsuccess = () => {
          const item = cursor.result
          if (item && item.value !== null && typeof item.value === 'object') {
            item.continue()
            return
          }
          database.close()
          resolve(!item)
        }
      }
    })
    if (!check)
      return { error: 'memory_storage' }
  }

  // Match a multiset to keep original duplicates and make retries safe.
  const missing = findMissingMemories(entries, memory.entries)

  const result = {
    source: entries.length,
    bound: entries.filter(entry => entry.persona).length,
    already_present: entries.length - missing.length,
    to_add: missing.length,
    written: 0,
  }
  if (apply && expected !== missing.length)
    return { ...result, preview_changed: 1 }
  if (apply && missing.length) {
    const added = await memory.addEntries(missing)
    result.written = added.length
    if (result.written !== result.to_add)
      return { error: 'bridge' }
  }
  return result
}

async function portableCard({ id, moduleURL }) {
  const stores = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s
  const auth = stores.get('auth')
  if (auth.userId !== 'local' || auth.isAuthenticated || auth.hasCredentials)
    return { error: 'offline' }
  const card = stores.get('airi-card').cards.get(id)
  if (!card)
    return { error: 'missing_card' }
  const displayModelsStore = stores.get('display-models')
  const module = await import(moduleURL)
  const exportPackage = Object.values(module).find(value =>
    typeof value === 'function' && value.name === 'exportAiriCardPackage')
  if (!exportPackage)
    return { error: 'bridge' }

  const copy = JSON.parse(JSON.stringify(card))
  copy.extensions.airi.avatarModels = []
  delete copy.extensions.airi.defaultAvatarModelId
  const archive = await exportPackage({ card: copy, displayModelsStore })
  const bytes = new Uint8Array(await archive.arrayBuffer())
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 16_384)
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16_384))
  return { content: btoa(binary) }
}

async function runMigration(state) {
  let result
  try {
    const request = JSON.parse(readFileSync(join(state, 'request.json'), 'utf8'))
    if (app.getVersion() !== version || request.version !== version || process.env.SERVER_CHANNEL_PORT !== port) {
      result = { error: 'version' }
    }
    else {
      restrictConnections(session.defaultSession)
      app.on('session-created', restrictConnections)
      const { win, assets } = await waitForLeader()
      if (request.action === 'memory' && request.bundle === 'ai.moeru.airi') {
        result = await runInWindow(win, migrateMemory, request, findMissingMemories)
      }
      else if (request.action === 'export-card' && request.bundle === 'dev.natsume.airi') {
        const modules = readdirSync(assets).filter(name => /^relative-time-[\w-]+\.js$/.test(name))
        if (modules.length !== 1)
          throw new Error('bridge')
        const response = await runInWindow(win, portableCard, {
          id: request.cardId,
          moduleURL: pathToFileURL(join(assets, modules[0])).href,
        })
        if (response.error) {
          result = response
        }
        else {
          const archive = Buffer.from(response.content, 'base64')
          writeFileSync(join(state, 'card.zip'), archive, { mode: 0o600, flag: 'wx' })
          result = { cards: 1 }
        }
      }
      else {
        result = { error: 'bridge' }
      }
    }
  }
  catch {
    result = { error: 'bridge' }
  }
  finally {
    try {
      const ready = join(state, 'result.json')
      const draft = join(state, 'result.pending')
      writeFileSync(draft, JSON.stringify(result), { mode: 0o600, flag: 'wx' })
      renameSync(draft, ready)
    }
    finally {
      // setup() must return before the extension host handles app shutdown.
      setImmediate(() => app.quit())
    }
  }
}

export default {
  id: 'airi-migration-helper',
  setup() {
    const configuredProfile = process.env.APP_USER_DATA_PATH
    const state = process.env.AIRI_MIGRATION_STATE
    if (!configuredProfile || state !== join(configuredProfile, stateName)
        || !existsSync(state) || realpathSync(state) !== state
        || app.getPath('userData') !== configuredProfile || app.getPath('sessionData') !== configuredProfile)
      return

    setImmediate(() => void runMigration(state))
  },
}

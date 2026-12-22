'use strict'

// The preload script of the stage window. It runs in a sandbox, so it is plain CommonJS
// and is not bundled. It gives the page two functions and nothing else.
// The channel names are the same as in `extension/main/electron-adapter.ts`.
const { contextBridge, ipcRenderer } = require('electron')

const TO_MAIN = 'natsume:stage:to-main'
const TO_STAGE = 'natsume:stage:to-stage'

contextBridge.exposeInMainWorld('natsume', {
  /** Sends one message object to the main layer. The main layer checks it. */
  send(message) {
    ipcRenderer.send(TO_MAIN, message)
  },
  /** Calls `callback` with each message object from the main layer. */
  onMessage(callback) {
    ipcRenderer.on(TO_STAGE, (_event, json) => {
      let message
      try {
        message = JSON.parse(json)
      }
      catch {
        return
      }
      callback(message)
    })
  },
})

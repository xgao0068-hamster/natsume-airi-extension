'use strict'

// The preload script of the settings window. The page is the one of the Hammerspoon plugin: it posts its
// messages to `webkit.messageHandlers.settings`, so that is the one function it gets here.
// The channel name is the same as in `extension/main/electron-adapter.ts`.
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('webkit', {
  messageHandlers: {
    settings: {
      postMessage(message) {
        ipcRenderer.send('natsume:settings:to-main', message)
      },
    },
  },
})

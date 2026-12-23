// The offline preview stands in for the preload script: the page talks to the frame that holds it.
window.natsume = {
  send: message => window.parent.postMessage(message, window.location.origin),
  onMessage: callback => window.addEventListener('message', (event) => {
    if (event.source === window.parent && event.origin === window.location.origin)
      callback(event.data)
  }),
}

# extension/stage

The renderer layer: the Live2D stage, the bubble, and the hit mask. It has no Node access.

`index.html` and `preload.cjs` are a placeholder stage: a plain shape that takes the mouse
and draws a bubble. It lets the window shell of `extension/main` be tried before the Live2D
stage exists. The Live2D stage replaces both files. The preload script must stay plain
CommonJS, because the sandbox cannot load a module.

The page talks to the main layer only through `window.natsume.send(message)` and
`window.natsume.onMessage(callback)`. The messages are the ones in `extension/shared/messages.ts`.

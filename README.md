# natsume-airi-extension

An extension for [AIRI](https://github.com/moeru-ai/airi) on macOS. It puts the Live2D character Natsume on the desktop.
You can pick her up, throw her, and put her on the edge of a window. She reacts to the chat of the official AIRI app.

This repository is at an early stage. There is nothing to install yet.

| Directory | Content |
| --- | --- |
| `extension/` | The AIRI extension: window, Live2D stage, physics, and window positions. |
| `raycast/` | The Raycast extension that asks Natsume and controls her. |
| `hammerspoon/` | The small adapter for a Hammerspoon setup. |

This project is not part of AIRI. It works with the official app and does not change it.

## License

The code has the [MIT license](LICENSE). The license does not cover the character art and the Live2D models.
The Live2D Cubism Core is not in this repository. The extension uses the copy in the AIRI app.

// Controls what plays now through MediaRemote, the framework that `watch/nowplaying.js` reads. Run it with
// `osascript -l JavaScript media-control.js play|pause|next|prev`; the result is one word. "Play" and "pause" are two
// commands of their own here, so nothing is toggled. It asks for no permission.
//
// The name differs from `media.ts` on purpose: the test runner resolves `./media` to a `.js` file before a `.ts`
// file.
//
// It looks first, in the same run, and sends nothing when there is no player or the state cannot be read: a bare
// "play" could open the music application.
ObjC.import('Foundation')

/** The numbers of `MRMediaRemoteCommand`. */
const COMMANDS = { play: 0, pause: 1, next: 4, prev: 5 }

/** `undefined`: the state cannot be read. */
function state() {
  const framework = $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/MediaRemote.framework/')
  if (!framework || !framework.load)
    return undefined
  const request = framework.classNamed('MRNowPlayingRequest')
  if (!request)
    return undefined
  const playing = !!request.localIsPlaying
  const path = request.localNowPlayingPlayerPath
  const client = path && path.client ? ObjC.unwrap(path.client.bundleIdentifier) : undefined
  return { playing, player: playing || !!client }
}

/** `done`, `idle` (nothing to control), `unknown` (not sent), or `failed`. */
function control(name) {
  const command = COMMANDS[name]
  let now
  try {
    now = state()
  }
  catch (error) {
    return 'unknown'
  }
  if (command === undefined || !now)
    return 'unknown'
  if (!now.player || (name === 'pause' && !now.playing))
    return 'idle'
  if (name === 'play' && now.playing)
    return 'done'
  try {
    ObjC.bindFunction('MRMediaRemoteSendCommand', ['bool', ['int', 'id']])
    if (!$.MRMediaRemoteSendCommand(command, $()))
      return 'failed'
    // The command goes to another process: this one does not end at once.
    $.NSThread.sleepForTimeInterval(0.2)
    return 'done'
  }
  catch (error) {
    return 'failed'
  }
}

function run(argv) {
  return control(argv[0])
}

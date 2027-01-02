// The system "now playing" (MediaRemote), as `launcher-player/nowplaying.js` reads it. Run it with
// `osascript -l JavaScript`; the result is one JSON line. It sends no Apple event to any application, so it
// needs no automation permission. The title, artist, and album become one number here and go no further.
//
// With `--stream <pid of the parent>` it stays: it looks once a second and prints a line when something
// changed, and one at least every half minute. So a process and the frameworks are loaded once, and not every
// few seconds. It ends with its parent, and after ten minutes, so that nothing in it grows for long.
ObjC.import('Foundation')

function hash(text) {
  let value = 5381
  for (let i = 0; i < text.length; i += 1)
    value = (value * 33 + text.charCodeAt(i)) % 4294967296
  return value
}

// The browsers, and Bilibili, that can be picked to be followed (`shared/follow-apps.ts`: change both). Of
// what they play nothing is read but that it plays: a title there is the title of a web page.
const FOLLOWABLE = [
  'com.apple.Safari', 'com.google.Chrome', 'company.thebrowser.dia', 'com.microsoft.edgemac', 'org.mozilla.firefox',
  'company.thebrowser.Browser', 'com.brave.Browser', 'com.bilibili.bilibiliPC',
]

// A browser may play through a helper process of its own. A system that cannot say leaves this out.
function parentOf(client) {
  try {
    return ObjC.unwrap(client.parentApplicationBundleIdentifier) || undefined
  }
  catch (error) {
    return undefined
  }
}

function nowPlaying() {
  const framework = $.NSBundle.bundleWithPath('/System/Library/PrivateFrameworks/MediaRemote.framework/')
  if (!framework || !framework.load)
    return null
  const request = framework.classNamed('MRNowPlayingRequest')
  if (!request)
    return null
  const out = { playing: !!request.localIsPlaying }
  const path = request.localNowPlayingPlayerPath
  if (path && path.client) {
    out.client = ObjC.unwrap(path.client.bundleIdentifier) || undefined
    out.parent = parentOf(path.client)
  }
  const item = request.localNowPlayingItem
  const info = item ? item.nowPlayingInfo : null
  if (info) {
    const get = (key) => {
      const value = info.valueForKey('kMRMediaRemoteNowPlayingInfo' + key)
      return value ? ObjC.unwrap(value) : ''
    }
    out.music = String(get('MediaType')).indexOf('Music') >= 0
    const title = FOLLOWABLE.indexOf(out.client) >= 0 || FOLLOWABLE.indexOf(out.parent) >= 0 ? '' : get('Title')
    if (title)
      out.track = hash([title, get('Artist'), get('Album')].join('\u0000'))
  }
  return out
}

function line() {
  try {
    return JSON.stringify(nowPlaying() || {})
  }
  catch (error) {
    return '{}'
  }
}

function stream(parent) {
  ObjC.bindFunction('getppid', ['int', []])
  const out = $.NSFileHandle.fileHandleWithStandardOutput
  const end = Date.now() + 600000
  let last = ''
  let printed = 0
  while (Date.now() < end && $.getppid() === parent) {
    const now = line()
    if (now !== last || Date.now() - printed >= 30000) {
      last = now
      printed = Date.now()
      out.writeData($(now + '\n').dataUsingEncoding($.NSUTF8StringEncoding))
    }
    $.NSThread.sleepForTimeInterval(1)
    // What the system sent meanwhile is taken in before the next look.
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.01))
  }
}

function run(argv) {
  if (argv[0] !== '--stream')
    return line()
  stream(Number(argv[1]))
}

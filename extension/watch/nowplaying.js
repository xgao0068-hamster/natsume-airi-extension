// The system "now playing" (MediaRemote), as `launcher-player/nowplaying.js` reads it. Run it with
// `osascript -l JavaScript`; the result is one JSON line. It sends no Apple event to any application, so it
// needs no automation permission. The title, artist, and album become one number here and go no further.
ObjC.import('Foundation')

function hash(text) {
  let value = 5381
  for (let i = 0; i < text.length; i += 1)
    value = (value * 33 + text.charCodeAt(i)) % 4294967296
  return value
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
  if (path && path.client)
    out.client = ObjC.unwrap(path.client.bundleIdentifier) || undefined
  const item = request.localNowPlayingItem
  const info = item ? item.nowPlayingInfo : null
  if (info) {
    const get = (key) => {
      const value = info.valueForKey('kMRMediaRemoteNowPlayingInfo' + key)
      return value ? ObjC.unwrap(value) : ''
    }
    out.music = String(get('MediaType')).indexOf('Music') >= 0
    const title = get('Title')
    if (title)
      out.track = hash([title, get('Artist'), get('Album')].join('\u0000'))
  }
  return out
}

function run() {
  try {
    return JSON.stringify(nowPlaying() || {})
  }
  catch (error) {
    return '{}'
  }
}

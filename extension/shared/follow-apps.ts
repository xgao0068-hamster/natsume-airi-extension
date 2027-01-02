/**
 * The browsers, and Bilibili, that "这些应用里放的也跟着动" can follow. None is picked by default, and one
 * that is not picked is never looked at. The identifiers here are also in `watch/sense.swift` and
 * `watch/nowplaying.js`: change them together (`browser-beat.test.ts` compares them).
 */
export const FOLLOW_APPS: readonly { id: string, name: string }[] = [
  { id: 'com.apple.Safari', name: 'Safari' },
  { id: 'com.google.Chrome', name: 'Chrome' },
  { id: 'company.thebrowser.dia', name: 'Dia' },
  { id: 'com.microsoft.edgemac', name: 'Edge' },
  { id: 'org.mozilla.firefox', name: 'Firefox' },
  { id: 'company.thebrowser.Browser', name: 'Arc' },
  { id: 'com.brave.Browser', name: 'Brave' },
  { id: 'com.bilibili.bilibiliPC', name: '哔哩哔哩' },
]

/** The picked ones of a stored map of identifier to `on`. */
export const pickedApps = (map: Readonly<Record<string, string>>): string[] =>
  FOLLOW_APPS.filter(app => map[app.id] === 'on').map(app => app.id)

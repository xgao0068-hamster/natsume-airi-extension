/**
 * The microphone, the rules of the name call, the call itself, and the voiceprint, put together as the
 * listen process uses them (`host.ts`). Nothing starts until `wake.arm()`.
 *
 * For the right ⌥ key (`talk-key.ts`): its `microphone` is `talkMicrophone(ears.mic)`, its `stopOthers` is
 * `ears.call.stop(…)`, and `keyDown` here is its `busy()`, so that a hit does not count and no voiceprint is
 * recorded while the key or a dictation records.
 */
import type { SpawnRecorder } from './mic'
import type { NameCallDeps, NameCallTip } from './wake-call'
import type { VoiceprintDeps, VoiceprintTip } from './voiceprint'
import type { WakeDeps } from './wake'

import { Microphone } from './mic'
import { Voiceprint } from './voiceprint'
import { WakeRules } from './wake'
import { NameCall } from './wake-call'

export interface EarsDeps extends
  Pick<NameCallDeps, 'time' | 'log' | 'config' | 'split' | 'hearer' | 'turn' | 'recognizer' | 'bank' | 'output' | 'stopVoice' | 'keyDown' | 'remove'>,
  Pick<WakeDeps, 'words' | 'modelDir' | 'speaking'>,
  Pick<VoiceprintDeps, 'files' | 'paths' | 'currentDevice' | 'embed' | 'download' | 'blocked' | 'now'> {
  spawn: SpawnRecorder
  tip: NameCallTip & VoiceprintTip
  /** Asks her voice to wait: the speakers are set up again. */
  holdVoice: (seconds: number) => void
  /** How long she still speaks, in seconds. */
  speakingLeft: () => number
  /** Where the recordings go. */
  dir: string
  mkdir: (dir: string) => void
}

export function createEars(deps: EarsDeps) {
  const mic = new Microphone({
    time: deps.time,
    spawn: deps.spawn,
    log: deps.log,
    aec: () => deps.config().aec,
    dir: deps.dir,
    clipDir: `${deps.dir}/wake`,
    mkdir: deps.mkdir,
    holdVoice: deps.holdVoice,
    speakingLeft: deps.speakingLeft,
    wakeArgs: () => wake.args(),
  })
  const wake: WakeRules = new WakeRules({
    time: deps.time,
    mic,
    log: deps.log,
    config: deps.config,
    words: deps.words,
    modelDir: deps.modelDir,
    voiceprintFiles: () => ({
      model: deps.files.size(deps.paths.model) === undefined ? undefined : deps.paths.model,
      profile: deps.files.size(deps.paths.profile) === undefined ? undefined : deps.paths.profile,
    }),
    speaking: deps.speaking,
    busy: () => deps.keyDown() || mic.busy() || call.recording(),
    remove: deps.remove,
  })
  const call: NameCall = new NameCall({ ...deps, wake })
  const voiceprint = new Voiceprint({
    ...deps,
    mic,
    wake,
    busy: () => deps.keyDown() || call.active(),
    enabled: () => deps.config().voiceprint,
  })

  wake.onHit = (word, score, stream) => call.hit(word, score, stream)
  wake.onStreamEnd = end => call.streamEnded(end)
  // The recorder hands the stream of the call over to the new segment.
  mic.beforeOpen = () => {
    if (call.active())
      call.stop('让给别的录音')
  }

  return {
    mic,
    wake,
    call,
    voiceprint,
    /** The settings changed. */
    settingsChanged(): void {
      if (!deps.config().wake && call.active())
        call.stop('关了一直在听')
      wake.settingsChanged()
    },
    dispose(): void {
      voiceprint.cancel('停插件')
      call.stop('停插件')
      wake.dispose()
    },
  }
}

-- The thin shell: the `natsume` service when the extension is the body.
--
-- The plugins of Hammerspoon (the desktop watchers, the reminders, the voice commands, the settings
-- panel, the launcher) talk to Natsume through the `natsume` service. This table has the same names.
-- Each call is of one of three kinds:
--   * An action that the control socket knows (show, hide, size, home, say, react, act, quiet) is sent to the
--     extension. If the extension is not running, it is dropped quietly (see control.lua).
--   * A reaction, a feedback, a face, a gesture, and a step of a voice turn go as `act`: what happened, from a
--     fixed list of names. The extension picks what she does. An older extension gets `react` with a face.
--   * A line of text (`say`, `speakOnly`, `react` with text) is also spoken by the voice of the old body
--     (ja.lua turns it into Japanese, voice.lua makes and plays it), when the bubble was delivered and
--     no quiet rule applies (see "Voice" below). Hammerspoon plays the sound; the extension only moves
--     the mouth for as long as the sound lasts (`speak`).
--   * The extension tells of a tap on her head and of a fall from a window (`listen` in control.lua).
--     The shell picks the line then, and it goes the way of every line: bubble, voice, mouth. The extension
--     picked her face itself, so none is sent back.
--   * An action that only the old body could do (walk, sit, pose, voice turn) does nothing.
--   * A question about the old body gets a plain answer for "she is standing quietly, nobody holds her":
--     not lifted, not sitting, not walking, not at the edge. The watchers then behave as if she is
--     just there, and they still say their lines. She is not visible while the extension is not there,
--     while the user has hidden her, or while do-not-disturb hides her.
--
-- Quiet times. The extension hears of them in three ways, and they stack in the extension:
--   * A game (`desktop.game`) is `quiet` with the reason `game`: she stays on the Dock and says nothing.
--   * Do-not-disturb (`desktop.dnd`) is `quiet` with the reason `dnd`: she is hidden.
--   * A meeting uses `hide` and `show` (watch/meeting.lua, with its own setting and its line before she goes).
-- A meeting, do-not-disturb, or a game whose watcher moved to the extension is not sent: the extension
-- sees it itself, and tells the shell (`state`), which gives it to the desktop plugin.
-- The other things that make the watchers quiet (WeChat in front, a study timer, a quiet app) are not sent.
-- The extension forgets all of this when it starts again, and Hammerspoon forgets what it sent when it
-- reloads. So the shell looks for the extension every POLL seconds, and tells it the whole state again
-- when it is there for the first time or has a new socket file.
-- A switch that was not read is not "off". While the desktop plugin still starts, the shell sends no
-- quiet line, so a reload does not show her for a moment while do-not-disturb is on. After WAIT_TICKS
-- looks without the plugin, it is taken as off: a plugin that is turned off must not leave her hidden.
--
-- Moved to the extension. The extension can take the voice, and the line of an application that Raycast
-- opened, over from Hammerspoon (the file `natsume/moved`, which only the extension reads). The shell goes
-- by what the extension answers to `moved`, and by nothing else:
--   * With `voice`, a line that is to be spoken goes as `line`, and no sound is made here. A line that must
--     stay quiet goes as `say`, as before. `voice.stop`, `voice.holdFor`, and `voice.speaking` go to the
--     extension and come back as events, so the callers of the voice module stay as they are.
--   * With `app-open`, init.lua drops the line of raycast-open.lua: the extension says it.
--   * While the extension is not there, the last answer holds: no sound and no error here.
--   * With `listen`, the extension hears the talk key and her name. The shell says so on the bus
--     (`listen.owner`) at each answer, and natsume-listen then leaves the keyboard and the microphone to it.
--     What the extension heard comes back as events of the control socket (LISTEN_EVENTS), and goes the way
--     of the same calls from natsume-listen. Here the last answer does not hold: without an answer,
--     natsume-listen listens again.
--
-- What goes through the socket is only a command of the fixed list, a line of text for `say`, and the
-- length of a sound for `speak`.
-- The text is shown in a bubble, and its Japanese form goes to the voice service, as the old body did.
-- It does not go to a model. The shell never adds the title of a window, the text of the clipboard,
-- or the name of an app by itself: it passes on the line that a watcher, the launcher, or
-- raycast-open.lua already made, and nothing else.
local S = {}

-- The kind of a reaction that the old body knew -> the face that an older extension shows for it.
S.EXPRESSIONS = {
  success = "smile",
  smile = "smile",
  failure = "sad",
  sad = "sad",
  touch = "shy",
  shy = "shy",
  surprise = "surprised",
  surprised = "surprised",
  angry = "angry",
  sleepy = "sleepy",
}

-- The tables below give names of ACT_NAMES in extension/shared/performances.ts. A name that is in none of
-- them does nothing, and a reaction then only shows its text, if it has one.

-- The kind of a reaction -> what happened.
S.ACTS = {
  success = "success",
  smile = "success",
  failure = "failure",
  sad = "failure",
  unclear = "unclear",
  praise = "praise",
  listen = "listen",
  coffee = "tea",
  touch = "tapHead",
  shy = "praise",
  surprise = "face.surprised",
  surprised = "face.surprised",
  angry = "face.angry",
  sleepy = "face.sleepy",
}

-- The name of a feedback (natsume-desktop) -> what happened. It says more than the kind, so it wins.
S.FEEDBACKS = {
  wave = "greet",
  watch = "schedule",
  readPaper = "readPaper",
  screenshot = "screenshot",
  giggle = "commandSucceeded",
  akimbo = "commandFailed",
  bow = "meeting",
  stretch = "sit",
  download = "download",
  hourglass = "focus",
  pourTea = "tea",
  tray = "meal",
  plugRed = "chargingLow",
  plugGreen = "charging",
  copied = "copied",
  pasted = "pasted",
  saved = "saved",
  undoLeft = "undo",
  undoRight = "undo",
  unmute = "unmute",
  volUpLow = "volume",
  volUpMid = "volume",
  volUpHigh = "volume",
  volDownLow = "volume",
  volDownMid = "volume",
  volDownHigh = "volume",
  music = "music",
  netDown = "netDown",
  netUp = "netUp",
  screenDim = "screenDim",
  screenBright = "screenBright",
  top = "moved",
  desktop = "moved",
  bigger = "resized",
  smaller = "resized",
}
-- say.lua asks for the kind "idle" with the feedback "watch" when it sends her to bed.
S.IDLE_FEEDBACKS = { watch = "bedtime" }

-- The face of the old body that a line asks for.
S.FACES = {
  laughing = "face.smile",
  happy = "face.smile",
  teasing = "face.mischief",
  sad = "face.sad",
  serious = "face.serious",
  thinking = "face.thinking",
  shy = "face.shy",
  embarrassed = "face.awkward",
  troubled = "face.worried",
  doubtful = "face.puzzled",
  annoyed = "face.disgust",
  blackface = "face.speechless",
  panicked = "face.startled",
}

-- A gesture of the old body, by its name in the action pack.
S.GESTURES = {
  ["点头"] = "action.nod",
  ["摇头"] = "action.shake",
  ["歪头"] = "action.tiltLeft",
  ["低头"] = "action.lookDown",
  ["抬头"] = "action.lookUp",
  ["鞠躬"] = "action.bow",
  ["挥手"] = "greet",
  ["捂嘴笑"] = "commandSucceeded",
}

-- A step of a voice turn -> what she does. The end of a turn comes as a reaction.
S.TURNS = {
  listen_start = "listen",
  listen_end = "think",
  task_started = "think",
  confirm_needed = "waiting",
}

S.SCALE_STEP = 0.25
S.DEFAULT_SCALE = 1
S.MIN_STEP_SCALE, S.MAX_STEP_SCALE = 0.5, 2
S.POLL = 3
-- How long `hush` (bubble only) and `announce` (speak in a meeting) stay valid for a line.
S.MARK_TTL = 15
-- How long a line waits for the extension to say that its sound started, or that there is none.
S.VOICE_WAIT = 30
S.WAIT_TICKS = 5
-- How many looks may go unanswered. At the next look, the extension that does not answer counts as not there.
S.SILENT_LOOKS = 2
-- The reasons of `quiet` that the shell owns, and those of them that hide her.
S.SWITCHES = { "dnd", "game" }
-- The watchers of natsume-desktop that the extension can take (the file `moved`).
S.DESK_ITEMS = { unlock = true, sitting = true, meal = true, battery = true, net = true,
  game = true, apps = true, meeting = true, volume = true, screen = true, focus = true, music = true, osu = true,
  shell = true, claude = true, files = true, osuday = true, study = true, tally = true,
  clock = true, menu = true, keys = true, wechat = true, window = true, output = true, touch = true,
  reminders = true, calendar = true, typing = true, notice = true, morning = true }
-- The reasons of `quiet` and the watcher that sees each of them.
S.QUIET_ITEM = { game = "game", dnd = "focus" }
S.HIDING = { "meeting", "dnd" }

-- The lines for a tap on her head, a window that closed, and one that shook her off (the old body's).
S.TOUCH_LINES = { "……别闹。", "……干什么。", "……在呢。", "嗯？", "……别摸头。" }
S.FELL_LINE = "……掉下来了。"
S.SHAKE_LINE = "……喂。"

-- The keys of the local settings. The first three are the ones of the old body, with the same meaning,
-- so that a switch back finds what the user chose. The size has its own key: the size of the extension
-- window is not in the unit of the old body.
S.KEYS = {
  hidden = "zhimo.natsume.hidden",
  muted = "zhimo.natsume.muted",
  mode = "zhimo.natsume.mode",
  scale = "zhimo.natsume.extensionScale",
  -- The extension had the settings when it was last asked: then it keeps the size, and this side does not tell it one.
  settingsTaken = "zhimo.natsume.settingsTaken",
  -- The extension was listening when it was last asked: natsume-listen reads it when it starts, and waits
  -- to hear who listens before it takes the talk key.
  listenTaken = "zhimo.natsume.listenTaken",
}

local function noop() end

-- deps:
--   control   the client of control.lua
--   switches() which quiet reasons are on now: { dnd = bool, game = bool } (the desktop plugin),
--             or nil while they are not known
--   ja, voice the modules of the old body that other plugins read (pure code, no window)
--   store     get(key), set(key, value): the local settings
--   emit      the bus: the other plugins listen to `natsume.react` and `natsume.turn`
--   listening()  true while the user holds a talk key or a recording runs (natsume-listen)
--   meeting()    true while the desktop plugin sees a meeting
--   touchLine(lines)  the line for a tap on her head (the desktop plugin), or nil
--   now()        seconds, for the marks of `hush` and `announce`
--   screen()  the main screen, for `where`
--   after(seconds, fn)  a one-shot timer, for a line whose sound never starts
--   desk()     the `remote` of the desktop plugin, for the watchers that moved, or nil
--   ledger     the reminders and events that are done with (ledger.lua)
--   notify(title, body, reminders)  a system notification; `reminders`: a click opens the Reminders app
--   listenFiles()  { vocabulary, private } of natsume-listen, two paths that only this side knows, or nil
--   reload()  reloads Hammerspoon (the user said so to the extension)
--   log(text) one line
function S.new(deps)
  local control = deps.control
  local store = deps.store or { get = function() return nil end, set = function() end }
  local emit = deps.emit or function() end
  local scale = tonumber(store.get(S.KEYS.scale)) or S.DEFAULT_SCALE
  local shown = store.get(S.KEYS.hidden) ~= true
  local mode = store.get(S.KEYS.mode) == "top" and "top" or "desktop"
  local muted = store.get(S.KEYS.muted) == true
  local quietOn = {}   -- reason -> true, as last told to the extension
  local synced         -- the identity of the socket that has the whole state
  local waited = 0     -- looks that found the switches not known
  local now = deps.now or os.time
  local hushed, announced = {}, {}   -- line -> the time when the mark ends
  local mouthUntil                   -- until when the mouth that the shell started moves
  local taken = {}                   -- what the extension says it took over
  local waiting = {}                 -- id of a line -> what to call when its sound starts or there is none
  local lineId = 0
  local heardUntil = 0               -- until when the sound of the extension is heard
  local toldConfig, toldGate         -- what the extension was told last
  local asked = false                -- whether it is known what the extension took over
  local silent = false               -- it is there and was asked, but does not answer: it has nothing until it does
  local looks = 0                    -- looks for the extension since the last one that was answered
  local remindedTo                   -- the socket of the AIRI that got the ledger
  local toldFlags, toldSettings      -- what the extension was told last about the watchers
  local cards, cardId = {}, 0        -- id of a card in the extension -> { pick, gone }
  local toldFile                     -- the socket that was told where settings.json is
  local pendingSet, pendingRemove, flushing = {}, {}, false
  local toldMenu                     -- and about the menu of the menu bar
  local toldVocabulary               -- the socket that was told where the voice vocabulary is
  local ownershipChanged             -- defined with the look for the extension

  local self = {
    owner = "extension",
    ja = deps.ja,
    -- Read by the watchers. The sizes of the old body do not mean anything here.
    config = { box = { w = 0, h = 0 }, scale = { default = S.DEFAULT_SCALE, min = S.MIN_STEP_SCALE, max = S.MAX_STEP_SCALE, step = S.SCALE_STEP } },
    walking = false,   -- a field in the old body, not a function
  }

  -- The voice that the other plugins use. It reads like the voice module; the calls that concern what is
  -- heard now also go to the extension when the voice is there.
  local real = deps.voice or {}
  local function heard(margin) return now() < heardUntil + (margin or 0) end
  self.voice = setmetatable({
    stop = function()
      if real.stop then pcall(real.stop) end
      if taken.voice then heardUntil = 0; control.voiceStop() end
    end,
    holdFor = function(seconds)
      if real.holdFor then pcall(real.holdFor, seconds) end
      if taken.voice then control.voiceHold(math.floor((tonumber(seconds) or 0) * 1000 + 0.5)) end
    end,
    speaking = function(margin)
      if taken.voice and heard(margin) then return true end
      return real.speaking ~= nil and real.speaking(margin) == true
    end,
  }, { __index = real })

  -- Its socket file is there, the last connection got through, and it answers what it is asked.
  local function there() return not silent and (control.online == nil or control.online()) end

  -- While nobody knows yet whether the extension has a watcher, Hammerspoon holds it back: one side only.
  -- It holds back only for an extension that is there, and only for SILENT_LOOKS looks (see tick).
  -- Without an extension, Hammerspoon has every watcher, also before the first look came back.
  function self.takes(item)
    if not S.DESK_ITEMS[item] then return taken[item] == true end
    return there() and (not asked or taken[item] == true)
  end
  -- Only once the extension said so: for a state that is read here until then.
  function self.taken(item) return taken[item] == true end

  local function deskTaken()
    for item in pairs(S.DESK_ITEMS) do if taken[item] then return true end end
    return false
  end
  local function desk() return deps.desk and deps.desk() end

  -- The other reasons to be quiet and the settings, each when it changed.
  function self.tellDesk()
    if not deskTaken() then toldFlags, toldSettings, toldMenu = nil, nil, nil; return end
    local d = desk()
    if not d then return end
    local flags = d.flags()
    local sent = control.encodeDesk(flags)
    if sent and sent ~= toldFlags and control.desk(flags) then toldFlags = sent end
    local config = d.config()
    local line = control.encodeConfig(config)
    if line and line ~= toldSettings and control.deskConfig(config) then toldSettings = line end
    local menu = d.menu and d.menu()
    local drawn = menu and control.encodeMenu(menu)
    if drawn and drawn ~= toldMenu and control.deskMenu(menu) then toldMenu = drawn end
  end
  function self.deskSpent(kind) if deskTaken() then control.deskSpent(kind) end end
  function self.deskEvent(name, minutes) if deskTaken() then control.deskEvent(name, minutes) end end
  function self.deskKeep(keep) if deskTaken() then control.deskKeep(keep) end end

  -- The card of choices, for choice.lua, once the extension shows it (the item `choice` of `moved`).
  local function endCard(id, pick, why)
    local card = cards[id]
    if not card then return end
    cards[id] = nil
    if pick then card.pick(pick) else card.gone(why) end
  end
  function self.takesCard() return taken.choice == true and there() end
  function self.choices(items, ttlMs, onPick, onGone)
    cardId = cardId + 1
    local id = cardId
    cards[id] = { pick = onPick, gone = onGone }
    local sent = control.choices(id, items, ttlMs, function(delivered) if not delivered then endCard(id) end end)
    if not sent then endCard(id) end
    return id
  end
  function self.choicesClose(id)
    if not cards[id] then return end
    cards[id] = nil
    control.choicesClose(id)
  end
  -- You asked for access in the settings: the helper of the extension asks for its own.
  function self.eventsAuth(entity) if control.eventsAuth then control.eventsAuth(entity) end end

  -- A stand-in for the window of the old body. The plugins ask it if she is visible and where her frame is.
  local window = { isVisible = function() return self.visible() end, frame = function() return nil end }
  for _, name in ipairs({ "show", "hide", "level", "orderAbove" }) do window[name] = function() end end

  -- Actions that go to the extension ------------------------------------------------------------

  function self.show() shown = true; store.set(S.KEYS.hidden, false); return control.show() end
  function self.hide() shown = false; store.set(S.KEYS.hidden, true); return control.hide() end
  function self.home() return control.home() end
  function self.quiet(on, reason)
    if reason then quietOn[reason] = on == true or nil
    elseif not on then quietOn = {} end
    -- The extension sees this one itself. An echo of it would keep her quiet after this side is gone, so
    -- only "off" goes, which also takes back what was sent before it was taken over.
    local item = reason and S.QUIET_ITEM[reason]
    if on and item and taken[item] then on = false end
    return control.quiet(on, reason)
  end

  function self.setScale(value)
    value = tonumber(value)
    if not value then return false end
    scale = value
    store.set(S.KEYS.scale, scale)
    return control.size(scale)
  end
  function self.resize(direction)
    local step = direction and direction < 0 and -S.SCALE_STEP or S.SCALE_STEP
    return self.setScale(math.max(S.MIN_STEP_SCALE, math.min(S.MAX_STEP_SCALE, scale + step)))
  end
  function self.scale() return scale end

  -- Voice ----------------------------------------------------------------------------------------
  -- The quiet rules of the old body (natsume.lua: speakLine, speakOnly) and of the things that stopped
  -- its lines before they got there (the speaking gate, hiding her).

  local function take(marks, text)
    local untilAt = marks[text]
    marks[text] = nil
    return untilAt ~= nil and untilAt > now()
  end

  -- Why she must not speak now, or nil. `inMeeting`: the line is one of the two of the meeting watcher.
  local function quietReason(inMeeting, checkListening)
    if muted then return "muted" end
    if not shown then return "hidden" end
    local switches = deps.switches and deps.switches()
    if quietOn.dnd or (switches and switches.dnd) then return "dnd" end
    if quietOn.game or (switches and switches.game) then return "game" end
    if not inMeeting and (quietOn.meeting or (deps.meeting and deps.meeting())) then return "meeting" end
    if checkListening and deps.listening and deps.listening() then return "listening" end
    return nil
  end

  -- The voice stopped early (mute, a new line, stopVoice): the mouth stops too.
  local function closeMouth()
    local untilAt = mouthUntil
    mouthUntil = nil
    if untilAt and untilAt > now() then control.speak(0) end
  end
  if deps.voice then deps.voice.onStop = closeMouth end

  local function moveMouth(seconds)
    if seconds <= 0 then return end
    mouthUntil = now() + seconds
    control.speak(math.floor(seconds * 1000 + 0.5))
  end

  -- Speaks the line. done(seconds) is called one time: with the length of the sound when it starts,
  -- or with 0 when there is no sound.
  local function voiceLine(text, done, inMeeting, checkListening)
    local ja, voice = deps.ja, deps.voice
    if not (ja and ja.say and voice and voice.say) then return done(0) end
    local reason = quietReason(inMeeting, checkListening)
    if reason then
      if deps.log then deps.log("voice: silent (" .. reason .. ")") end
      return done(0)
    end
    local japanese = ja.say(text)
    if not japanese then
      -- voice.log keeps its own way: it names the line, so that the table can get it.
      if voice.note then voice.note("没有日语：" .. text) end
      return done(0)
    end
    local ok = pcall(voice.say, japanese, function(seconds)
      seconds = tonumber(seconds) or 0
      moveMouth(seconds)
      done(seconds)
    end)
    if not ok then
      if deps.log then deps.log("voice: silent (error)") end
      done(0)
    end
  end

  -- The voice is in the extension: a line that may be spoken goes as `line`, and it is the extension that
  -- shows the bubble, makes the sound, and moves the mouth. `say` is for a line that stays quiet.
  local function quietLine(text, done)
    return control.say(text, function() done(0) end)
  end

  local function handOver(text, done, inMeeting, checkListening)
    local ja = deps.ja
    local reason = quietReason(inMeeting, checkListening)
    if reason then
      if deps.log then deps.log("voice: silent (" .. reason .. ")") end
      return quietLine(text, done)
    end
    -- A sentence that was put together is in no table: its Japanese goes with it.
    local japanese = ja and ja.takeOnce and ja.takeOnce(text) or nil
    if not japanese and ja and ja.all and #ja.all(text) == 0 then
      if deps.voice and deps.voice.note then deps.voice.note("没有日语：" .. text) end
      return quietLine(text, done)
    end
    lineId = lineId + 1
    local id, timer = lineId, nil
    waiting[id] = function(seconds)
      waiting[id] = nil
      if timer then pcall(function() timer:stop() end) end
      done(seconds)
    end
    local function finish(seconds) if waiting[id] then waiting[id](seconds) end end
    local sent = control.line(id, text, japanese, function(delivered, why)
      if not delivered then
        finish(0)
        -- An older extension took the place of the one that answered.
        if why == "invalid" then taken = {}; ownershipChanged(); control.say(text) end
      elseif not (control.listening and control.listening()) then finish(0)   -- no event would come
      end
    end)
    if not sent then finish(0)
    elseif waiting[id] and deps.after then timer = deps.after(S.VOICE_WAIT, function() timer = nil; finish(0) end) end
    return sent
  end

  local function dropWaiting()
    heardUntil = 0
    local all = {}
    for _, finish in pairs(waiting) do all[#all + 1] = finish end
    for _, finish in ipairs(all) do finish(0) end
  end

  -- Sends the bubble, and speaks when the extension has taken it.
  local function line(text, onStart, checkListening)
    local called = false
    local function done(seconds)
      if called then return end
      called = true
      if type(onStart) == "function" then pcall(onStart, seconds) end
    end
    local quietOnly, inMeeting = false, false
    if type(text) == "string" then quietOnly, inMeeting = take(hushed, text), take(announced, text) end
    if taken.voice and type(text) == "string" and text ~= "" then
      local sent
      if quietOnly then sent = quietLine(text, done) else sent = handOver(text, done, inMeeting, checkListening) end
      if not sent then done(0) end
      return sent
    end
    local sent = control.say(text, function(delivered)
      if not delivered or quietOnly then return done(0) end
      voiceLine(text, done, inMeeting, checkListening)
    end)
    if not sent then done(0) end
    return sent
  end

  -- The next `say` or `react` with this line shows the bubble only (the watchers, for what she says by herself).
  function self.hush(text) if type(text) == "string" then hushed[text] = now() + S.MARK_TTL end end
  -- The next `say` or `react` with this line may be spoken in a meeting (her own two lines about it).
  function self.announce(text) if type(text) == "string" then announced[text] = now() + S.MARK_TTL end end

  function self.say(text) return line(text, nil, true) end
  -- The bubble and the voice. The caller waits for the start of the voice. As in the old body, a held
  -- talk key is not checked here: the answer to the wake word runs before the recording.
  function self.speakOnly(text, onStart) return line(text, onStart, false) end

  -- The line of a reaction, and the word on the bus.
  local function tell(kind, text)
    if type(text) == "string" and text ~= "" then line(text, nil, true) end
    emit("natsume.react", kind, text)
    return true
  end

  -- kind: what happened ("success", "failure", ...). text: the line for the bubble, if any.
  -- opts.feedback: the name of a feedback (natsume-desktop).
  function self.react(kind, text, opts)
    local feedback = type(opts) == "table" and opts.feedback or nil
    local name
    if kind == "idle" then name = S.IDLE_FEEDBACKS[feedback] end
    name = name or S.FEEDBACKS[feedback] or S.ACTS[kind]
    local legacy = S.EXPRESSIONS[kind]
    if name then control.act(name, legacy) elseif legacy then control.react(legacy) end
    return tell(kind, text)
  end

  -- What the watchers ask for without a reaction. false: there is nothing for this name, or it was not sent.
  local function act(table_, key, legacy)
    local name = table_[key or ""]
    if not name then return false end
    return control.act(name, legacy) == true
  end
  function self.feedback(name) return act(S.FEEDBACKS, name) end
  function self.gesture(name) return act(S.GESTURES, name) end
  -- nil ends a face of the old body. The face of the extension ends by itself.
  function self.face(name) return act(S.FACES, name, S.EXPRESSIONS[name]) end

  -- An event of the extension. It already shows the face, and leaves the bubble to the shell.
  local function onDesk(word, event)
    if word == "choice" then
      local id = math.tointeger(event.id)
      if id then endCard(id, type(event.pick) == "string" and event.pick or nil) end
      return
    end
    -- What the extension is done with, so that this side does not say it again after it takes over.
    if word == "reminded" then
      if deps.ledger then deps.ledger.merge({ event }) end
      return
    end
    if word == "notify" then
      if deps.notify and type(event.title) == "string" and type(event.body) == "string" then
        deps.notify(event.title, event.body, event.reminders == true)
      end
      return
    end
    local d = desk()
    if not d then return end
    if word == "state" then if d.state then d.state(event) end
    elseif word == "said" and type(event.kind) == "string" then d.said(event.kind, event.text)
    elseif word == "mark" then d.mark(event.key, event.value)
    elseif word == "nag" then d.nag(event.sit, event.meal)
    elseif word == "pick" and type(event.id) == "string" then d.pick(event.id)
    elseif word == "ask" and math.tointeger(event.id) then
      d.facts(event.what, function(facts) control.deskFacts(math.tointeger(event.id), facts) end, event)
    elseif word == "cursor" or word == "study" or word == "use" then d.keep(word, event)
    elseif word == "request" and type(event.what) == "string" then d.request(event.what)
    end
  end

  -- What was changed on the settings window: kept here too, so a way back finds it.
  local function onSettings(word, event)
    if word == "panel" then
      if deps.openPanel then deps.openPanel() end
    elseif word == "keys" then
      if deps.forgetKeys then deps.forgetKeys() end
    elseif word == "local" then
      if type(event.scale) == "number" then scale = event.scale; store.set(S.KEYS.scale, scale) end
      if type(event.muted) == "boolean" then muted = event.muted; store.set(S.KEYS.muted, muted) end
      if type(event.hidden) == "boolean" then shown = not event.hidden; store.set(S.KEYS.hidden, event.hidden) end
    end
  end

  -- What the extension heard. It goes the way of the same calls from natsume-listen.
  local function onListen(word, event)
    if word == "listen" then emit("listen.state", event)
    elseif word == "turn" then self.turn(event.name, event.ear == true and { ear = true } or nil)
    elseif word == "react" then self.react(event.kind, event.text, { feedback = event.feedback })
    elseif word == "command" and type(event.command) == "string" then emit("natsume.command", event.command)
    elseif word == "reload" and deps.reload then deps.reload()
    end
  end

  -- Who listens. "The extension" is said at each answer: natsume-listen takes that as a lease, and listens
  -- again when it is not renewed. "This side" is said once, when it was the extension before.
  local function listenOwner(owns)
    local had = store.get(S.KEYS.listenTaken) == true
    if not owns and not had then return end
    if owns ~= had then store.set(S.KEYS.listenTaken, owns) end
    emit("listen.owner", owns)
  end

  local function onEvent(word, id, ms)
    if type(id) == "table" then
      if word == "listen" or word == "turn" or word == "react" or word == "command" or word == "reload" then
        return onListen(word, id)
      end
      if word == "local" or word == "panel" or word == "keys" then return onSettings(word, id) end
      return onDesk(word, id)
    end
    if word == "speaking" then
      heardUntil = now() + (ms or 0) / 1000
      if id and waiting[id] then waiting[id]((ms or 0) / 1000) end
    elseif word == "spoke" then heardUntil = math.min(heardUntil, now())
    elseif word == "silent" then
      if id and waiting[id] then waiting[id](0) end
    elseif word == "touch" and not taken.touch then
      local lines = S.TOUCH_LINES
      local ok, text = pcall(function() return deps.touchLine and deps.touchLine(lines) end)
      tell("touch", ok and text or lines[math.random(#lines)])
    elseif word == "fell" then tell("surprise", S.FELL_LINE)
    elseif word == "shake" then tell("angry", S.SHAKE_LINE)
    end
  end

  -- One event of a voice turn. The old body drives its state machine with it. Here she shows that she
  -- listens or thinks, and the plugins that listen on the bus are told.
  function self.turn(event, payload)
    act(S.TURNS, event)
    -- A recording starts: the extension must not take it for a meeting.
    if event == "listen_start" and taken.meeting and deps.after then deps.after(0.1, self.tellDesk) end
    if event == "task_started" and taken["app-open"] then control.appHold() end
    emit("natsume.turn", event, payload)
  end

  -- Actions that only the old body could do ------------------------------------------------------

  for _, name in ipairs({
    "setFacing", "clearBubble", "holdBubble", "releaseBubble", "hold", "fade",
    "watchHover", "setWeather", "setBadge", "walk", "stopWalk", "walkNow", "settle", "seatReact",
    "setHome", "setMode", "setStayDesktop", "windowMoved", "standOn", "jumpTo", "toDock", "lift", "drop", "push",
    "glance", "summon", "stop",
  }) do
    self[name] = noop
  end
  function self.claimClick() return noop end                -- the undo function of a click claim
  -- The extension has no pose for a cup of tea: "not started" makes the watcher show a bubble instead.
  function self.tea() return false, "extension" end
  function self.stopVoice() self.voice.stop() end

  -- What the extension needs to know for the sounds it makes: the settings of the voice, and the reasons to
  -- keep quiet that only Hammerspoon sees. Each is sent when it changed.
  local function tellVoice()
    if not taken.voice then toldConfig, toldGate = nil, nil; return end
    local c = deps.voice and deps.voice.config
    if c then
      local config = { engine = c.engine, vary = c.vary ~= false, timeoutS = c.fish and c.fish.timeout or 8, sovitsRoot = c.sovits and c.sovits.root }
      local key = table.concat({ tostring(config.engine), tostring(config.vary), tostring(config.timeoutS), tostring(config.sovitsRoot) }, "\n")
      if key ~= toldConfig and control.voiceConfig(config) then toldConfig = key end
    end
    local gate = {
      muted = muted,
      listening = deps.listening ~= nil and deps.listening() == true,
      meeting = deps.meeting ~= nil and deps.meeting() == true,
    }
    local key = tostring(gate.muted) .. tostring(gate.listening) .. tostring(gate.meeting)
    if key ~= toldGate and control.voiceGate(gate) then toldGate = key end
  end

  -- The settings (moved item `settings`): the extension writes settings.json, this side sends what it changed.
  -- One line for the changes that come together, such as the switches of one step of "how much she says".
  local function settings() return deps.settings and deps.settings() end
  local function flushSettings()
    flushing = false
    local set, names = pendingSet, {}
    for key in pairs(pendingRemove) do names[#names + 1] = key end
    table.sort(names)
    pendingSet, pendingRemove = {}, {}
    if next(set) == nil and #names == 0 then return end
    local function ourselves()
      local s = settings()
      if s and s.writeBack then s.writeBack(set, names) end
    end
    if not control.settingSet(set, names, function(ok) if not ok then ourselves() end end) then ourselves() end
  end
  local function storeSettings(set, remove)
    if not (taken.settings and (control.online == nil or control.online())) then return false end
    for key, value in pairs(set) do pendingSet[key], pendingRemove[key] = value, nil end
    for _, key in ipairs(remove) do pendingRemove[key], pendingSet[key] = true, nil end
    if not deps.after then flushSettings()
    elseif not flushing then flushing = true; deps.after(0.05, flushSettings) end
    return true
  end
  local function settingsOwner()
    local s = settings()
    if s and s.delegate then s.delegate(taken.settings and storeSettings or nil) end
  end

  function self.setMuted(value)
    muted = value == true
    store.set(S.KEYS.muted, muted)
    if muted then self.stopVoice() end
    tellVoice()
  end
  function self.setMode(value)
    if value == "top" or value == "desktop" then mode = value; store.set(S.KEYS.mode, mode) end
  end

  -- Questions about the old body -------------------------------------------------------------------

  function self.visible()
    if not shown then return false end
    -- The extension hides her for a meeting by itself.
    if taken.meeting and deps.meeting and deps.meeting() then return false end
    for _, reason in ipairs(S.HIDING) do
      if quietOn[reason] then return false end
    end
    return there()
  end
  function self.mode() return mode end
  function self.muted() return muted end
  function self.stayDesktop() return false end
  function self.renderStatus() return "extension", "身体在官方 AIRI 的扩展里" end
  function self.gestures() return {} end
  function self.webview() return window end
  function self.frontWindow() return nil end
  function self.windows() return {} end   -- the list of windows that she can stand on: the extension reads them, not Hammerspoon
  function self.winById() return nil end
  function self.windowOK() return nil end
  for _, name in ipairs({ "lifted", "sitting", "busy", "away", "skipWhileEdge", "edgeHidden" }) do
    self[name] = function() return false end
  end
  -- She is never busy walking, talking, or held: the watchers may speak.
  function self.calm() return true end
  -- Not "dock", "window", or "air": the watchers that make her climb a window do not start.
  function self.ground() return { kind = "extension" } end
  function self.where()
    local screen = deps.screen and deps.screen()
    local frame = screen and screen:frame() or { x = 0, y = 0, w = 0, h = 0 }
    return { screen = screen, x = frame.x + frame.w / 2, w = 0, frame = frame }
  end

  -- The commands of the launcher ("make her bigger", "hide") --------------------------------------

  -- cmd: the string that `natsume.command` carries. ctx: for the services of other plugins.
  function self.command(cmd, ctx)
    if cmd == "hide" then self.hide()
    elseif cmd == "show" then self.show()
    elseif cmd == "bigger" then self.show(); self.resize(1)
    elseif cmd == "smaller" then self.show(); self.resize(-1)
    elseif cmd == "reset" then self.show(); self.setScale(S.DEFAULT_SCALE)
    elseif cmd == "top" or cmd == "desktop" then self.setMode(cmd)
    elseif cmd == "mute" then self.setMuted(true)
    elseif cmd == "unmute" then self.setMuted(false)
    elseif cmd == "settings" then
      -- The window in AIRI, when the settings are there. Its button opens the old panel for the rest.
      if taken.settings and control.online() and control.openSettings() then return end
      local panel = ctx and ctx.use("panel")
      if panel and panel.open then panel.open() end
    elseif cmd == "quit" then
      local launcher = ctx and ctx.use("launcher")
      if launcher and launcher.show then launcher.show({ query = "退出 Hammerspoon" })
      else self.react("failure", "启动器关着，退出要从菜单栏的 Hammerspoon 图标点。") end   -- the launcher is handed to Raycast: not silent
    end
  end

  -- Whether the extension had the settings at the last answer. Then it keeps whether she is shown: what is
  -- kept here is only a copy, and is not told again.
  local function keptThere() return store.get(S.KEYS.settingsTaken) == true end

  -- Tells the extension what the user chose earlier (hidden, size). The extension may not run yet: then the
  -- commands are dropped, and it starts with its own defaults.
  function self.sync()
    if not shown and not keptThere() then control.hide() end
    if scale ~= S.DEFAULT_SCALE and store.get(S.KEYS.settingsTaken) ~= true then control.size(scale) end
  end

  -- Tells the extension the whole state: hidden by the user (or by a meeting), and each quiet reason,
  -- on or off. It never sends `show`, so it does not bring back one who was hidden in another way.
  -- Each command has its own connection, so there is no "clear all, then set": one line for each reason.
  -- While the switches are not known, no quiet line goes and it returns false, unless `giveUp` is true.
  function self.reconcile(giveUp)
    if not shown and not keptThere() then control.hide() end
    local now
    if deps.switches then
      now = deps.switches()
      if now == nil and not giveUp then return false end
    end
    for _, reason in ipairs(S.SWITCHES) do self.quiet(now ~= nil and now[reason] == true, reason) end
    return true
  end

  -- Which watchers are the extension's changed: the quiet reasons are said again, each in its new way, and
  -- the desktop plugin takes back what it now has to see itself.
  local owned = ""
  function ownershipChanged()
    local names = { asked and "asked" or "" }
    for item in pairs(S.DESK_ITEMS) do if taken[item] then names[#names + 1] = item end end
    table.sort(names)
    local key = table.concat(names, ",")
    if key == owned then return false end
    owned = key
    emit("desktop.owned")
    return true
  end
  -- Only the reasons that are on: an "off" for a switch that was not read yet could show her for a moment.
  local function quietAgain()
    for _, reason in ipairs(S.SWITCHES) do
      if quietOn[reason] then self.quiet(true, reason) end
    end
  end

  -- Asked, and no answer: the extension has none of the watchers, and she counts as not there, so a line that
  -- must not get lost goes as a notification. desktop.owned lets this side say what came due while it held back.
  local function takeBack()
    silent, asked = true, true
    for item in pairs(S.DESK_ITEMS) do taken[item] = nil end
    taken.choice, taken.listen, taken["menu-own"] = nil, nil, nil
    listenOwner(false)
    for id in pairs(cards) do endCard(id) end
    local d = desk()
    if d and d.state then d.state(nil) end
    if ownershipChanged() then quietAgain() end
  end

  -- One look for the extension. It reconciles when the extension is new to us.
  function self.tick()
    -- The looks before this one asked, or tried to, and nothing came back.
    if looks >= S.SILENT_LOOKS and not silent then takeBack() end
    looks = looks + 1
    control.probe(function(up)
      if not up then
        synced, waited, asked, silent, looks = nil, 0, true, false, 0
        -- The watchers come back to Hammerspoon at once.
        for item in pairs(S.DESK_ITEMS) do taken[item] = nil end
        taken.choice, taken.listen, taken["menu-own"] = nil, nil, nil
        taken.settings, toldFile = nil, nil
        toldVocabulary = nil
        listenOwner(false)
        control.unlisten(); dropWaiting()
        for id in pairs(cards) do endCard(id) end
        local d = desk()
        if d and d.state then d.state(nil) end
        ownershipChanged()
        return
      end
      control.listen(onEvent)
      local identity = control.identity()
      if identity ~= synced then toldConfig, toldGate, toldFlags, toldSettings, toldMenu = nil, nil, nil, nil, nil end
      -- Where settings.json is, before the question: the extension takes the settings only when it knows.
      local s = identity ~= toldFile and settings()
      if s and s.path and control.settingsFile(s.path, s.read) then toldFile = identity end
      -- And where the voice vocabulary is: it listens only when it has read it.
      local files = identity ~= toldVocabulary and control.listenFiles and deps.listenFiles and deps.listenFiles()
      if files and control.listenFiles(files.vocabulary, files.private) then toldVocabulary = identity end
      if control.moved then
        control.moved(function(set)
          looks, silent = 0, false
          -- Newly its own, or another AIRI behind the same answer (it started again between two looks).
          local newReminded = false
          for _, item in ipairs({ "reminders", "calendar" }) do
            if set[item] and (not taken[item] or identity ~= remindedTo) then newReminded = true end
          end
          if newReminded then remindedTo = identity end
          local had = keptThere()
          taken, asked = set, true
          store.set(S.KEYS.settingsTaken, set.settings == true)
          listenOwner(set.listen == true)
          -- It had the settings and does not have them now: whether she is shown is told from here again.
          if had and not set.settings and not shown then control.hide() end
          settingsOwner()
          if ownershipChanged() then quietAgain() end
          -- After the plugins stopped their own lines: what this side is done with, and what still waits.
          if newReminded and deps.ledger and control.deskReminded then
            local entries = deps.ledger.all()
            if #entries > 0 then control.deskReminded(entries) end
          end
          tellVoice()
          self.tellDesk()
        end)
      else
        asked, silent, looks = true, false, 0
        listenOwner(false)
        ownershipChanged()
      end
      if identity == synced then return end
      if self.reconcile(waited >= S.WAIT_TICKS) then synced, waited = identity, 0
      else waited = waited + 1 end
    end)
  end

  return self
end

-- Wires the shell to the bus and to the real Hammerspoon. Returns the service and a stop function.
-- `launcher.done` and `launcher.fail` are the receipts that the launcher sends after a command.
function S.start(ctx, deps)
  local Control = require("plugins.natsume.control")
  local control = Control.new({
    path = deps.path,
    decode = function(text) return hs.json.decode(text) end,
    exists = function(path) return hs.fs.attributes(path, "mode") ~= nil end,
    identity = function(path)
      local a = hs.fs.attributes(path)
      return a and table.concat({ tostring(a.ino), tostring(a.change), tostring(a.modification) }, ":")
    end,
    socket = function(callback) return hs.socket.new(callback) end,
    after = function(seconds, fn)
      local timer = ctx.after(seconds, fn)
      -- A stopped timer is also let go, so that the plugin does not keep one entry per command.
      return { stop = function() pcall(function() timer:stop() end); if ctx.drop then ctx.drop(timer) end end }
    end,
    log = deps.log,
  })
  local self = S.new({
    control = control,
    ledger = require("plugins.natsume.ledger"),
    notify = function(title, body, reminders)
      local click = reminders and function() hs.application.launchOrFocusByBundleID("com.apple.reminders") end or nil
      hs.notify.new(click, { title = title, informativeText = body, withdrawAfter = 0, soundName = hs.notify.defaultNotificationSound }):send()
    end,
    desk = function()
      local desktop = ctx.use("desktop")
      return desktop and desktop.remote
    end,
    ja = deps.ja,
    voice = deps.voice,
    store = require("core.store"),
    settings = function()
      local S_ = ctx.use("settings")
      if not (S_ and S_.setDelegate and S_.path) then return nil end
      return { path = S_.path, read = require("core.paths").prefRead(S_.path), delegate = S_.setDelegate, writeBack = S_.writeBack }
    end,
    listenFiles = function()
      local listen = ctx.use("listen")
      local V = listen and listen.vocab
      if not (V and V.path) then return nil end
      local paths = require("core.paths")
      return { vocabulary = paths.prefRead(V.path), private = V.path ~= V.seedPath and paths.privateFile("private-vocab.json") or nil }
    end,
    reload = function() ctx.after(0.2, hs.reload) end,
    openPanel = function()
      local panel = ctx.use("panel")
      if panel and panel.open then panel.open() end
    end,
    forgetKeys = function()
      local keychain = require("core.keychain")
      for _, service in ipairs({ "fish-audio", "deepseek-api", "soniox-api" }) do keychain.forget(service) end
    end,
    emit = ctx.emit,
    screen = function() return hs.screen.mainScreen() end,
    switches = function()
      local desktop = ctx.use("desktop")
      if not (desktop and desktop.switches) then return nil end
      return desktop.switches()
    end,
    listening = function()
      local listen = ctx.use("listen")
      return listen ~= nil and listen.busy ~= nil and listen.busy() == true
    end,
    meeting = function()
      local desktop = ctx.use("desktop")
      return desktop ~= nil and desktop.meeting ~= nil and desktop.meeting() == true
    end,
    now = function() return hs.timer.secondsSinceEpoch() end,
    after = function(seconds, fn)
      local timer = ctx.after(seconds, fn)
      return { stop = function() pcall(function() timer:stop() end); if ctx.drop then ctx.drop(timer) end end }
    end,
    touchLine = function(lines)
      local desktop = ctx.use("desktop")
      return desktop ~= nil and desktop.touchLine ~= nil and desktop.touchLine(lines) or nil
    end,
    log = deps.log,
  })
  -- The voice settings of the old body (natsume.lua registers the same ones).
  if ctx.settings and deps.voice and deps.voice.config then
    ctx.settings({
      { key = "voice.engine", labels = { fish = "Fish Audio「角色音色」", sovits = "只用本机 GPT-SoVITS" }, label = "主声音", help = "Fish Audio 连不上时自动换本机", page = "声音", kind = "enum", values = { "fish", "sovits" } },
      { key = "voice.timeout", label = "一句最多等", help = "超过就不念了，字照样出", page = "声音", kind = "num", min = 2, max = 30, unit = "秒", path = { "fish", "timeout" } },
      { key = "voice.vary", label = "说法换着念", help = "同一句有几种说法、按时段挑的，轮着念；关掉只念第一种。说法写在 natsume/japanese-lines.json", page = "声音", kind = "bool" },
    }, deps.voice.config, 10)
  end
  self.sync()
  ctx.on("desktop.said", function(kind) self.deskSpent(kind) end)
  ctx.on("desktop.tray", function() self.tellDesk() end)
  ctx.on("desktop.deskEvent", function(name, minutes) self.deskEvent(name, minutes) end)
  ctx.on("desktop.deskKeep", function(keep) self.deskKeep(keep) end)
  for _, name in ipairs({ "natsume.meeting", "desktop.mic", "desktop.stuck", "launcher.show", "launcher.hide", "chat.closed" }) do
    -- After the other listeners of this event have set their flags.
    ctx.on(name, function() ctx.after(0.1, self.tellDesk) end)
  end
  ctx.on("desktop.game", function(on) self.quiet(on == true, "game"); self.tellDesk() end)
  ctx.on("desktop.dnd", function(on) self.quiet(on == true, "dnd") end)
  ctx.keep(hs.timer.doEvery(S.POLL, self.tick))
  ctx.on("launcher.done", function(text) self.react("success", text) end)
  ctx.on("launcher.fail", function(text) self.react("failure", text) end)
  ctx.on("natsume.command", function(cmd) self.command(cmd, ctx) end)
  function self.stop()
    self.stopVoice(); control.close()
    local s = ctx.use("settings")
    if s and s.setDelegate then s.setDelegate(nil) end
  end
  return self
end

return S

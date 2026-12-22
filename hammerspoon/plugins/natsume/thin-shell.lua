-- The thin shell: the `natsume` service when the extension is the body.
--
-- The plugins of Hammerspoon (the desktop watchers, the reminders, the voice commands, the settings
-- panel, the launcher) talk to Natsume through the `natsume` service. This table has the same names.
-- Each call is of one of three kinds:
--   * An action that the control socket knows (show, hide, size, home, say, react, quiet) is sent to the
--     extension. If the extension is not running, it is dropped quietly (see control.lua).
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
-- The other things that make the watchers quiet (WeChat in front, a study timer, a quiet app) are not sent.
-- The extension forgets all of this when it starts again, and Hammerspoon forgets what it sent when it
-- reloads. So the shell looks for the extension every POLL seconds, and tells it the whole state again
-- when it is there for the first time or has a new socket file.
-- A switch that was not read is not "off". While the desktop plugin still starts, the shell sends no
-- quiet line, so a reload does not show her for a moment while do-not-disturb is on. After WAIT_TICKS
-- looks without the plugin, it is taken as off: a plugin that is turned off must not leave her hidden.
--
-- What goes through the socket is only a command of the fixed list, and a line of text for `say`.
-- The text is only shown in a bubble. It does not go to a model. The shell never sends the title of a
-- window, the text of the clipboard, or the name of an app by itself: it passes on the line that a
-- watcher or the launcher already made for the bubble, and nothing else.
local S = {}

-- The kind of a reaction that the old body knew -> the name of an expression of the Live2D model.
-- A kind that is not here only shows its text, if it has one.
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

S.SCALE_STEP = 0.25
S.DEFAULT_SCALE = 1
S.MIN_STEP_SCALE, S.MAX_STEP_SCALE = 0.5, 2
S.POLL = 3
S.WAIT_TICKS = 5
-- The reasons of `quiet` that the shell owns, and those of them that hide her.
S.SWITCHES = { "dnd", "game" }
S.HIDING = { "meeting", "dnd" }

-- The keys of the local settings. The first three are the ones of the old body, with the same meaning,
-- so that a switch back finds what the user chose. The size has its own key: the size of the extension
-- window is not in the unit of the old body.
S.KEYS = {
  hidden = "zhimo.natsume.hidden",
  muted = "zhimo.natsume.muted",
  mode = "zhimo.natsume.mode",
  scale = "zhimo.natsume.extensionScale",
}

local function noop() end

-- deps:
--   control   the client of control.lua
--   switches() which quiet reasons are on now: { dnd = bool, game = bool } (the desktop plugin),
--             or nil while they are not known
--   ja, voice the modules of the old body that other plugins read (pure code, no window)
--   store     get(key), set(key, value): the local settings
--   emit      the bus: the other plugins listen to `natsume.react` and `natsume.turn`
--   screen()  the main screen, for `where`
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

  local self = {
    owner = "extension",
    ja = deps.ja,
    voice = deps.voice,
    -- Read by the watchers. The sizes of the old body do not mean anything here.
    config = { box = { w = 0, h = 0 }, scale = { default = S.DEFAULT_SCALE, min = S.MIN_STEP_SCALE, max = S.MAX_STEP_SCALE, step = S.SCALE_STEP } },
    walking = false,   -- a field in the old body, not a function
  }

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

  function self.say(text) return control.say(text) end
  -- No voice in the extension: the bubble only. The caller waits for the start of the voice, so it is
  -- told at once that the voice lasts no time.
  function self.speakOnly(text, onStart)
    local sent = control.say(text)
    if type(onStart) == "function" then pcall(onStart, 0) end
    return sent
  end

  -- kind: what happened ("success", "failure", ...). text: the line for the bubble, if any.
  function self.react(kind, text)
    local name = S.EXPRESSIONS[kind]
    if name then control.react(name) end
    if type(text) == "string" and text ~= "" then control.say(text) end
    emit("natsume.react", kind, text)
    return true
  end

  -- One event of a voice turn. The old body drives its state machine with it. Here it only tells the
  -- plugins that listen on the bus.
  function self.turn(event, payload) emit("natsume.turn", event, payload) end

  -- Actions that only the old body could do ------------------------------------------------------

  for _, name in ipairs({
    "feedback", "hush", "face", "setFacing", "clearBubble", "holdBubble", "releaseBubble", "hold", "fade",
    "watchHover", "setWeather", "setBadge", "walk", "stopWalk", "walkNow", "settle", "seatReact",
    "setHome", "setMode", "setStayDesktop", "windowMoved", "standOn", "jumpTo", "toDock", "lift", "drop", "push",
    "glance", "summon", "gesture", "stop",
  }) do
    self[name] = noop
  end
  function self.claimClick() return noop end                -- the undo function of a click claim
  -- The extension has no voice and no pose for a cup of tea: "not started" makes the watcher show a bubble instead.
  function self.tea() return false, "extension" end
  function self.setMuted(value) muted = value == true; store.set(S.KEYS.muted, muted) end
  function self.setMode(value)
    if value == "top" or value == "desktop" then mode = value; store.set(S.KEYS.mode, mode) end
  end

  -- Questions about the old body -------------------------------------------------------------------

  function self.visible()
    if not shown then return false end
    for _, reason in ipairs(S.HIDING) do
      if quietOn[reason] then return false end
    end
    return control.online == nil or control.online()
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
      local panel = ctx and ctx.use("panel")
      if panel and panel.open then panel.open() end
    elseif cmd == "quit" then
      local launcher = ctx and ctx.use("launcher")
      if launcher and launcher.show then launcher.show({ query = "退出 Hammerspoon" })
      else self.react("failure", "启动器关着，退出要从菜单栏的 Hammerspoon 图标点。") end   -- the launcher is handed to Raycast: not silent
    end
  end

  -- Tells the extension what the user chose earlier (hidden, size). The extension may not run yet: then the
  -- commands are dropped, and it starts with its own defaults.
  function self.sync()
    if not shown then control.hide() end
    if scale ~= S.DEFAULT_SCALE then control.size(scale) end
  end

  -- Tells the extension the whole state: hidden by the user (or by a meeting), and each quiet reason,
  -- on or off. It never sends `show`, so it does not bring back one who was hidden in another way.
  -- Each command has its own connection, so there is no "clear all, then set": one line for each reason.
  -- While the switches are not known, no quiet line goes and it returns false, unless `giveUp` is true.
  function self.reconcile(giveUp)
    if not shown then control.hide() end
    local now
    if deps.switches then
      now = deps.switches()
      if now == nil and not giveUp then return false end
    end
    for _, reason in ipairs(S.SWITCHES) do self.quiet(now ~= nil and now[reason] == true, reason) end
    return true
  end

  -- One look for the extension. It reconciles when the extension is new to us.
  function self.tick()
    control.probe(function(up)
      if not up then synced, waited = nil, 0; return end
      local identity = control.identity()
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
    ja = deps.ja,
    voice = deps.voice,
    store = require("core.store"),
    emit = ctx.emit,
    screen = function() return hs.screen.mainScreen() end,
    switches = function()
      local desktop = ctx.use("desktop")
      if not (desktop and desktop.switches) then return nil end
      return desktop.switches()
    end,
    log = deps.log,
  })
  self.sync()
  ctx.on("desktop.game", function(on) self.quiet(on == true, "game") end)
  ctx.on("desktop.dnd", function(on) self.quiet(on == true, "dnd") end)
  ctx.keep(hs.timer.doEvery(S.POLL, self.tick))
  ctx.on("launcher.done", function(text) self.react("success", text) end)
  ctx.on("launcher.fail", function(text) self.react("failure", text) end)
  ctx.on("natsume.command", function(cmd) self.command(cmd, ctx) end)
  function self.stop() control.close() end
  return self
end

return S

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
--     just there, and they still say their lines.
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

local function noop() end

-- deps:
--   control   the client of control.lua
--   ja, voice the modules of the old body that other plugins read (pure code, no window)
--   screen()  the main screen, for `where`
--   log(text) one line
function S.new(deps)
  local control = deps.control
  local scale = S.DEFAULT_SCALE
  local shown = true
  local mode = "desktop"
  local muted = false

  local self = {
    owner = "extension",
    ja = deps.ja,
    voice = deps.voice,
    -- Read by the watchers. The sizes of the old body do not mean anything here.
    config = { box = { w = 0, h = 0 }, scale = { default = S.DEFAULT_SCALE, min = 0.5, max = 2, step = S.SCALE_STEP } },
  }

  -- Actions that go to the extension ------------------------------------------------------------

  function self.show() shown = true; return control.show() end
  function self.hide() shown = false; return control.hide() end
  function self.home() return control.home() end
  function self.quiet(on, reason) return control.quiet(on, reason) end

  function self.setScale(value)
    value = tonumber(value)
    if not value then return false end
    scale = value
    return control.size(scale)
  end
  function self.resize(direction)
    local step = direction and direction < 0 and -S.SCALE_STEP or S.SCALE_STEP
    return self.setScale(scale + step)
  end
  function self.scale() return scale end

  function self.say(text) return control.say(text) end
  self.speakOnly = function(text) return control.say(text) end   -- no voice in the extension: the bubble only

  -- kind: what happened ("success", "failure", ...). text: the line for the bubble, if any.
  function self.react(kind, text)
    local name = S.EXPRESSIONS[kind]
    if name then control.react(name) end
    if type(text) == "string" and text ~= "" then control.say(text) end
    return true
  end

  -- Actions that only the old body could do ------------------------------------------------------

  for _, name in ipairs({
    "turn", "feedback", "hush", "face", "setFacing", "clearBubble", "holdBubble", "releaseBubble", "hold", "fade",
    "watchHover", "setWeather", "setBadge", "study", "tea", "walk", "stopWalk", "walkNow", "settle", "seatReact",
    "setHome", "setMode", "setStayDesktop", "windowMoved", "standOn", "jumpTo", "toDock", "lift", "drop", "push",
    "glance", "summon", "gesture", "stop",
  }) do
    self[name] = noop
  end
  function self.claimClick() return noop end                -- the undo function of a click claim
  function self.setMuted(value) muted = value == true end
  function self.setMode(value) if value == "top" or value == "desktop" then mode = value end end

  -- Questions about the old body -------------------------------------------------------------------

  function self.visible() return shown end
  function self.mode() return mode end
  function self.muted() return muted end
  function self.stayDesktop() return false end
  function self.renderStatus() return "extension", "the extension draws Natsume" end
  function self.gestures() return {} end
  function self.webview() return nil end
  function self.frontWindow() return nil end
  for _, name in ipairs({ "lifted", "sitting", "walking", "busy", "away", "calm", "skipWhileEdge", "edgeHidden" }) do
    self[name] = function() return false end
  end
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
      if launcher and launcher.show then launcher.show({ query = "quit Hammerspoon" }) end
    end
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
    socket = function(callback) return hs.socket.new(callback) end,
    after = function(seconds, fn) return ctx.after(seconds, fn) end,
    log = deps.log,
  })
  local self = S.new({
    control = control,
    ja = deps.ja,
    voice = deps.voice,
    screen = function() return hs.screen.mainScreen() end,
    log = deps.log,
  })
  ctx.on("launcher.done", function(text) self.react("success", text) end)
  ctx.on("launcher.fail", function(text) self.react("failure", text) end)
  ctx.on("natsume.command", function(cmd) self.command(cmd, ctx) end)
  function self.stop() control.close() end
  return self
end

return S

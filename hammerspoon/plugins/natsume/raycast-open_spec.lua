-- raycast-open.lua: which application did Raycast open.
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok, same = T.it, T.eq, T.ok, T.same
local R = require("plugins.natsume.raycast-open")
local ja = require("plugins.natsume.ja")

local SAFARI = { bid = "com.apple.Safari", name = "Safari" }
local NOTES = { bid = "com.apple.Notes", name = "Notes" }

local function world()
  local w = { clock = 100, panel = false, front = "com.apple.finder", told = {}, timers = {} }
  w.rule = R.new({
    now = function() return w.clock end,
    onScreen = function() return w.panel end,
    front = function() return w.front end,
    after = function(sec, fn) w.timers[#w.timers + 1] = { at = w.clock + sec, fn = fn } end,
    opened = function(name) w.told[#w.told + 1] = name end,
    isSelf = require("core.appid").isSelf,                 -- what R.start passes
  })
  function w.pass(sec)
    local untilAt = w.clock + sec
    while true do
      local nextOne
      for i, t in ipairs(w.timers) do if t.at <= untilAt and (not nextOne or t.at < w.timers[nextOne].at) then nextOne = i end end
      if not nextOne then break end
      local t = table.remove(w.timers, nextOne)
      w.clock = t.at
      t.fn()
    end
    w.clock = untilAt
  end
  function w.show() w.panel = true; w.rule.notification("AXWindowCreated") end
  function w.close() w.panel = false; w.rule.notification("AXUIElementDestroyed") end
  function w.activate(app) w.rule.app("activated", app) end
  return w
end

T.section("Raycast opened it")

it("panel, close, activation: told one time", function()
  local w = world()
  w.show(); w.close(); w.pass(0.4)
  w.activate(SAFARI)
  same(w.told, { "Safari" })
end)

it("the activation comes while the panel is still on the screen; the close after it gives no second chance", function()
  local w = world()
  w.show(); w.activate(SAFARI)
  w.close()
  w.activate(NOTES)
  same(w.told, { "Safari" })
end)

it("the activation comes before the notification of the close", function()
  local w = world()
  w.show(); w.pass(1)
  w.panel = false
  w.activate(SAFARI)
  eq(#w.told, 0)
  w.rule.notification("AXUIElementDestroyed")
  w.pass(0.5)
  same(w.told, { "Safari" })
end)

it("a slow start: it began right after the panel, and comes to the front seconds later", function()
  local w = world()
  w.show(); w.close()
  w.rule.app("launching", SAFARI)
  w.pass(6)
  w.activate(SAFARI)
  same(w.told, { "Safari" })
end)

T.section("Raycast did not open it")

it("Dock, ⌘Tab, a click: no panel", function()
  local w = world()
  w.activate(SAFARI)
  w.pass(1)
  eq(#w.told, 0)
end)

it("Esc, and much later another application", function()
  local w = world()
  w.show(); w.close(); w.pass(5)
  w.activate(SAFARI)
  w.pass(1)
  eq(#w.told, 0)
end)

it("Esc with no notification of the close: silent, not wrong", function()
  local w = world()
  w.show(); w.pass(1)
  w.panel = false
  w.pass(60)
  w.activate(SAFARI)
  w.pass(1)
  eq(#w.told, 0)
  w.activate(NOTES)
  w.pass(1)
  eq(#w.told, 0)
end)

it("Esc, and the application that was in front comes to the front again", function()
  local w = world()
  w.show(); w.close()
  w.activate({ bid = "com.apple.finder", name = "Finder" })
  eq(#w.told, 0)
end)

it("Raycast, Hammerspoon, and AIRI (the window of Natsume) are never told", function()
  local w = world()
  for _, bid in ipairs({ "com.raycast.macos", "org.hammerspoon.Hammerspoon", "ai.moeru.airi" }) do
    w.show(); w.close()
    w.activate({ bid = bid, name = "x" })
  end
  eq(#w.told, 0)
end)

it("a window that floats for a long time is not the search panel", function()
  local w = world()
  w.show(); w.pass(R.MAX_OPEN + 1)
  w.activate(SAFARI)
  w.pass(1)
  w.activate(NOTES)
  w.pass(1)
  eq(#w.told, 0)
end)

T.section("one time")

it("the same application within 2 seconds is told one time; later again", function()
  local w = world()
  w.show(); w.close(); w.activate(SAFARI)
  w.pass(1)
  w.show(); w.close(); w.activate(SAFARI)
  eq(#w.told, 1)
  w.pass(2)
  w.show(); w.close(); w.activate(SAFARI)
  eq(#w.told, 2)
end)

it("after a voice command started, the receipt of the command is the only line", function()
  local w = world()
  w.rule.suppress()
  w.show(); w.close(); w.activate(SAFARI)
  eq(#w.told, 0)
end)

it("the line has a Japanese form", function()
  ok(ja.say("打开 Safari 了。"):find("Safari", 1, true))
end)

T.section("wired to Hammerspoon: Raycast starts later, and starts again")

it("attaches at an application event, and again for the new process", function()
  local running, rows, front = nil, {}, "com.apple.finder"
  local observers, clock, appEvent, told = {}, 100, nil, {}
  hs.application.applicationsForBundleID = function(bid) if bid == R.RAYCAST and running then return { running } end return {} end
  hs.application.frontmostApplication = function() return { bundleID = function() return front end } end
  hs.application.watcher = { launching = 0, launched = 1, activated = 5, new = function(fn)
    appEvent = fn
    return { start = function(self) return self end, stop = function() end }
  end }
  hs.axuielement = {
    applicationElement = function() return {} end,
    observer = { new = function(pid)
      local o = { pid = pid, names = {}, stopped = false }
      function o:callback(fn) o.fire = fn end
      function o:addWatcher(_, name) o.names[#o.names + 1] = name end
      function o:start() return self end
      function o:stop() o.stopped = true end
      observers[#observers + 1] = o
      return o
    end },
  }
  hs.window = { list = function() return rows end }
  hs.timer.secondsSinceEpoch = function() return clock end
  local ctx = { after = function() end, on = function() end, keep = function(o) return o end, drop = function() end, log = function() end }
  local function raycast(pid) return { pid = function() return pid end } end
  local function app(bid) return { bundleID = function() return bid end, name = function() return "Safari" end } end
  local function panel(pid) return { { kCGWindowOwnerPID = pid, kCGWindowLayer = 8, kCGWindowBounds = { Width = 750, Height = 475 } } } end

  local made = R.start(ctx, function(name) told[#told + 1] = name end)
  eq(#observers, 0, "Raycast is not running: nothing, and no error")
  eq(made.status().attached, false)

  running = raycast(11)
  appEvent("Notes", 5, app("com.apple.Notes"))
  eq(#observers, 1)
  eq(#observers[1].names, #R.NOTIFICATIONS)
  rows = panel(11); observers[1].fire(observers[1], nil, "AXWindowCreated")
  rows = {}; observers[1].fire(observers[1], nil, "AXUIElementDestroyed")
  appEvent("Safari", 5, app("com.apple.Safari"))
  same(told, { "Safari" })

  running = raycast(12)
  clock = clock + 10
  appEvent("Notes", 5, app("com.apple.Notes"))
  eq(#observers, 2)
  eq(observers[1].stopped, true)
  rows = panel(12); observers[2].fire(observers[2], nil, "AXWindowCreated")
  rows = {}; observers[2].fire(observers[2], nil, "AXUIElementDestroyed")
  appEvent("Safari", 5, app("com.apple.Safari"))
  eq(#told, 2)

  -- A window on layer 0 (the settings of Raycast) is not the panel.
  clock = clock + 10
  rows = { { kCGWindowOwnerPID = 12, kCGWindowLayer = 0, kCGWindowBounds = { Width = 800, Height = 600 } } }
  appEvent("Safari", 5, app("com.apple.Safari"))
  eq(#told, 2)
end)

T.done()

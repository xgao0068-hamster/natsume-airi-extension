-- "Raycast opened an application" (only when the launcher is handed to Raycast).
--
-- Raycast tells nobody what it opens, and its panel does not become the frontmost application, so the
-- application events alone cannot tell Raycast from the Dock or ⌘Tab. The rule: an application that
-- starts or comes to the front while the panel of Raycast is on the screen, or right after it left,
-- was opened by Raycast.
--
-- Why accessibility notifications: when the event of the application arrives, the panel is usually
-- gone, so a look at the window list at that moment is not enough. An accessibility observer on
-- Raycast is told when its windows and its focus change. Each notification only triggers one look at
-- the window list (CGWindowList: owner, layer, size). No title and no text of the panel is read, and
-- nothing is polled. If the notification of the close never arrives, the module stays silent.
-- Which notifications the real panel sends is not confirmed on a machine yet: see status().
--
-- R.new is the rule with no Hammerspoon in it. R.start wires it.
local R = {}

R.RAYCAST = "com.raycast.macos"
R.RECENT = 1.5       -- seconds after the panel left
R.DEDUPE = 2         -- seconds: one application is told one time
R.ARM = 15           -- seconds: a slow start that began right after the panel may come to the front this late
R.LATE = 0.3         -- seconds: how long an event waits for the notification of the close
R.SETTLE = 0.15      -- seconds: a second look after a notification, for a window list that is behind
R.MAX_OPEN = 120     -- seconds: a floating window that stays longer is not the search panel (notes, chat)
R.SUPPRESS = 2       -- seconds after a voice command started
R.SKIP = { [R.RAYCAST] = true, ["ai.moeru.airi"] = true }   -- this application itself: deps.isSelf
R.NOTIFICATIONS = {
  "AXWindowCreated", "AXUIElementDestroyed", "AXFocusedWindowChanged", "AXFocusedUIElementChanged",
  "AXMainWindowChanged", "AXWindowMiniaturized",
}

-- deps:
--   now()          seconds
--   onScreen()     true when the panel of Raycast is on the screen
--   front()        the bundle ID of the frontmost application, or nil
--   after(sec, fn) a one-shot timer
--   opened(name)   Raycast opened this application
--   isSelf(bid)    true for the application that runs this code (optional)
function R.new(deps)
  local open, openedAt, openFront, closedAt, used = false, nil, nil, nil, false
  local armed, told = {}, {}   -- bundle ID -> time
  local suppressUntil = 0
  local counts, last = {}, "none"
  local self = {}

  -- fromNotification: only a notification says that the panel closed just now.
  local function look(fromNotification)
    local shown = deps.onScreen() == true
    if shown and not open then
      open, openedAt, openFront, closedAt, used = true, deps.now(), deps.front(), nil, false
    elseif not shown and open and fromNotification then
      open = false
      if not used then closedAt = deps.now() end
    end
    return shown
  end

  local function recent()
    if look(false) then return not used and deps.now() - openedAt <= R.MAX_OPEN end
    return closedAt ~= nil and deps.now() - closedAt <= R.RECENT
  end

  -- One close of the panel stands for one application.
  local function consume() closedAt, used = nil, true end

  local function tell(bid, name)
    consume()
    armed[bid] = nil
    local now = deps.now()
    if now < suppressUntil then last = "voice"; return end
    if told[bid] and now - told[bid] < R.DEDUPE then last = "repeat"; return end
    told[bid] = now
    last = "told"
    deps.opened(name)
  end

  function self.notification(kind)
    counts[kind] = (counts[kind] or 0) + 1
    look(true)
    deps.after(R.SETTLE, function() look(true) end)
  end

  -- kind: "launching", "launched", or "activated". app: { bid, name }
  function self.app(kind, app)
    local bid, name = app.bid, app.name
    if not bid or not name or name == "" then return end
    if R.SKIP[bid] or (deps.isSelf and deps.isSelf(bid)) then return end
    if kind ~= "activated" then
      if recent() then armed[bid] = deps.now(); consume() end
      return
    end
    local function decide(late)
      if armed[bid] and deps.now() - armed[bid] <= R.ARM then return tell(bid, name) end
      if recent() then
        -- Esc: the application that was in front when the panel came is not one that Raycast opened.
        if bid == openFront then last = "same-app"; return end
        return tell(bid, name)
      end
      -- The panel was seen, is gone, and its notification may be on the way.
      if open and not used and deps.onScreen() ~= true then
        if not late then return deps.after(R.LATE, function() decide(true) end) end
        open = false   -- no notification came: forget this panel
      end
      last = "not-raycast"
    end
    decide(false)
  end

  -- Raycast quit: forget its panel.
  function self.reset() open, openedAt, openFront, closedAt, used = false, nil, nil, nil, false end
  function self.suppress() suppressUntil = deps.now() + R.SUPPRESS end

  -- Counts and the last decision, no names.
  function self.status()
    local out = {}
    for k, v in pairs(counts) do out[k] = v end
    return { notifications = out, last = last, open = open }
  end

  return self
end

-- Wires the rule to Hammerspoon. `opened(name)` is called for each application that Raycast opened.
function R.start(ctx, opened)
  local U = require("core.util")
  local AppID = require("core.appid")
  local observer, pid, seen = nil, nil, {}   -- seen: layers of the windows of Raycast, for status()
  local rule

  local function onScreen()
    if not pid then return false end
    local found = false
    local ok, rows = pcall(hs.window.list, true)
    for _, w in ipairs(ok and rows or {}) do
      if w.kCGWindowOwnerPID == pid then
        local layer, b = w.kCGWindowLayer or 0, w.kCGWindowBounds or {}
        if (b.Width or 0) >= 300 and (b.Height or 0) >= 40 then
          seen[layer] = true
          -- The panel floats above the normal windows (layer 0: the settings window of Raycast).
          if layer > 0 then found = true end
        end
      end
    end
    return found
  end

  rule = R.new({
    now = function() return hs.timer.secondsSinceEpoch() end,
    onScreen = onScreen,
    front = function()
      local app = hs.application.frontmostApplication()
      return app and app:bundleID()
    end,
    after = function(sec, fn) ctx.after(sec, fn) end,
    opened = opened,
    isSelf = AppID.isSelf,
  })

  local function detach()
    if observer then pcall(function() observer:stop() end); ctx.drop(observer) end
    observer, pid = nil, nil
    rule.reset()
  end

  -- Attaches to the running Raycast. macOS posts no launch event for a menu bar application such as
  -- Raycast, so this runs at every application event: a later start or a restart is picked up there.
  local function attach()
    local app = U.running(R.RAYCAST)
    local now = app and app:pid()
    if now == pid and (observer or not now) then return end
    detach()
    if not now then return end
    local ok, made = pcall(function()
      local o = hs.axuielement.observer.new(now)
      o:callback(function(_, _, notification) rule.notification(notification) end)
      local element = hs.axuielement.applicationElement(app)
      local added = 0
      for _, n in ipairs(R.NOTIFICATIONS) do
        if pcall(o.addWatcher, o, element, n) then added = added + 1 end
      end
      assert(added > 0, "no notification")
      o:start()
      return o
    end)
    if not ok then
      ctx.log("raycast-observer", { ok = false })
      return
    end
    observer, pid = ctx.keep(made, function(o) o:stop() end), now
  end

  local kinds = {
    [hs.application.watcher.launching] = "launching",
    [hs.application.watcher.launched] = "launched",
    [hs.application.watcher.activated] = "activated",
  }
  local watcher = hs.application.watcher.new(function(name, event, app)
    local ok = pcall(function()
      attach()
      local kind = kinds[event]
      if kind and app then rule.app(kind, { bid = app:bundleID(), name = name or app:name() }) end
    end)
    if not ok then ctx.log("raycast-open", { ok = false }) end
  end)
  ctx.keep(watcher:start())
  ctx.on("natsume.turn", function(event) if event == "task_started" then rule.suppress() end end)
  pcall(attach)

  return {
    status = function()
      local s = rule.status()
      s.attached = observer ~= nil
      s.layers = {}
      for layer in pairs(seen) do s.layers[#s.layers + 1] = layer end
      return s
    end,
  }
end

return R

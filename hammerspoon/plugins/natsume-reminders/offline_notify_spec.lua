-- PRO-1092：身体归扩展、扩展没在跑时，到点提醒改发系统通知，一条不漏、也不重复。
-- 用真的提醒模块、真的桌面互动（init.lua 的 status、闸门、说话出口、日程和游戏两个监视器）、真的薄壳和控制口客户端。
-- 假的只有套接字和套接字文件、系统通知、提醒事项小程序的读数、不相干的监视器。
-- 跑：sh test/run.sh offline_notify_spec
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, same = T.it, T.eq, T.same

local SOCK = "/tmp/natsume-offline-notify-spec.sock"
local realAttributes = hs.fs.attributes

-- 只留 game、calendar 两个监视器：别的和这件事无关
for _, name in ipairs({ "unlock", "sitting", "battery", "net", "meeting", "focus", "shell", "claude", "files", "wechat",
  "osu", "study", "menu", "facing", "rain", "apps", "music", "translate", "tray", "meal", "touch", "tally", "weather",
  "notice", "keys", "volume", "screen" }) do
  package.loaded["plugins.natsume-desktop.watch." .. name] = { start = function() end }   -- 不回东西：status() 会读有对象的监视器
end
package.loaded["plugins.natsume-desktop.watch.window"] = { start = function() end,
  frontFullscreen = function() return false end }
package.loaded["plugins.natsume-desktop.out-probe"] = { new = function() return { request = function() end } end }
package.loaded["plugins.natsume-desktop.act"] = { install = function() end }
package.loaded["core.log"] = { open = function() return { line = function() end } end }
package.loaded["core.web"] = { page = function() return "<html></html>" end }

-- opts.present = false：扩展没在跑。opts.body = "hammerspoon"：身体归 Hammerspoon（假的旧身体，这时看不见）
-- opts.moved：扩展说它接管了哪几项（默认一项没有）。opts.mute = true：扩展连得上，但不回 `moved`
-- opts.look = false：薄壳还一次都没看过扩展。默认起好以后看一次（真机上是起来 S.POLL 秒后的第一下计时器）
local function world(opts)
  -- 「说过了」的记录每个场景从空的开始
  hs.settings.clear("zhimo.natsume.ledger"); require("plugins.natsume.ledger").reset()
  opts = opts or {}
  local bus = require("core.bus").new()
  local w = { present = opts.present ~= false, lines = {}, notes = {}, timers = {}, kept = {}, items = {},
    moved = opts.moved or {}, mute = opts.mute == true }

  hs.host.idleTime = function() return 10 end          -- 没在打字
  hs.window = { focusedWindow = function() return nil end }
  hs.notify = { defaultNotificationSound = "x", new = function(_, n)
    return { send = function() w.notes[#w.notes + 1] = { title = n.title, text = n.informativeText } end }
  end }
  hs.fs.attributes = function(path, what)
    if path ~= SOCK then
      if path:match("%.sock$") then return realAttributes(path, what) end
      return { mode = "file", modification = 1 }       -- 提醒事项小程序当作已经编好
    end
    if not w.present then return nil end
    if what == "mode" then return "socket" end
    return { ino = 1, change = 0, modification = 0 }
  end
  hs.socket = { new = function(callback)
    local s = {}
    function s:connect(_, done) if w.present then done() end end
    function s:write(data)
      local line = data:gsub("\n$", "")
      if line:find('"subscribe"', 1, true) then s.listens, w.listener = true, callback
      else
        s.asks = line:find('"type":"moved"', 1, true) ~= nil
        w.lines[#w.lines + 1] = line
      end
    end
    function s:read()
      if s.listens and s.acked then return end
      if s.asks and w.mute then return end
      s.acked = true
      local moved = {}
      for _, item in ipairs(w.moved) do moved[#moved + 1] = '"' .. item .. '"' end
      callback(s.asks and ('{"v":1,"ok":true,"moved":[' .. table.concat(moved, ",") .. ']}\n') or '{"v":1,"ok":true}\n')
    end
    function s:connected() return true end
    function s:disconnect() end
    return s
  end }

  local function after(_, fn)
    local timer = { fn = fn, stopped = false }
    function timer:stop() self.stopped = true end
    w.timers[#w.timers + 1] = timer
    return timer
  end
  local services = {}
  local function context(name)
    return { after = after, drop = function() end, keep = function(o) w.kept[#w.kept + 1] = o; return o end,
      on = function(ev, fn) return bus.on(ev, fn, name) end, emit = function(ev, ...) return bus.emit(ev, ...) end,
      use = function(n) return services[n] end, log = function() end }
  end

  if opts.body == "hammerspoon" then
    services.natsume = { visible = function() return false end }
  else
    services.natsume = require("plugins.natsume.thin-shell").start(context("natsume"),
      { path = function() return SOCK end, ja = {}, voice = {}, log = function() end })
  end

  local plugin = require("plugins.natsume-desktop.init")
  local ctx = context("natsume-desktop")
  ctx.config = {}
  for k, v in pairs(plugin.defaults) do ctx.config[k] = v end
  ctx.here = T.root .. "/plugins/natsume-desktop/"
  ctx.settings = function() end
  ctx.provide = function(n, svc) services[n] = svc end
  plugin.start(ctx)
  w.desktop = services.desktop

  package.loaded["plugins.natsume-reminders.reminders"] = nil
  w.R = require("plugins.natsume-reminders.reminders")
  w.R.today = function(cb) cb(w.items) end
  if opts.body ~= "hammerspoon" then w.R.start(context("natsume-reminders")) end

  -- 桌面互动和薄壳经 ctx.after 挂的计时器跑一轮
  function w.run()
    local list = w.timers
    w.timers = {}
    for _, timer in ipairs(list) do if not timer.stopped then timer.fn() end end
  end
  -- 薄壳定时看扩展在不在
  function w.poll() for _, o in ipairs(w.kept) do if o.every then o.fn() end end end
  -- 提醒模块「攒着到期」的兜底计时器到点
  function w.holdExpires()
    for _, timer in ipairs(T.fake.timers) do
      if timer.running and timer.sec >= w.R.HOLD - 5 then timer.running = false; timer.fn() end
    end
  end
  -- 发给扩展的 say 里带 part 的有几行
  function w.said(part)
    local n = 0
    for _, line in ipairs(w.lines) do
      local command = hs.json.decode(line)
      if command.type == "say" and command.text:find(part, 1, true) then n = n + 1 end
    end
    return n
  end
  function w.done() if opts.body ~= "hammerspoon" then w.R.stop() end end
  -- 薄壳看一次扩展（只走薄壳那一个定时器）
  function w.look() services.natsume.tick() end
  -- 扩展经订阅连接发来一个事件
  function w.event(line) w.listener(line .. "\n") end
  -- 交给扩展的单子里有几条
  function w.handedOver()
    local n = 0
    for _, line in ipairs(w.lines) do
      local command = hs.json.decode(line)
      if command.type == "desk-reminded" then n = n + #command.entries end
    end
    return n
  end
  if opts.body ~= "hammerspoon" and opts.look ~= false then w.look() end
  return w
end

-- 刚到点的一条。「说过了的」记录当作一小时前就有了：补说只补记录开始以后到点的
local function overdue(id, title) return { id = id, title = title, due = os.time() - 5 } end
local function oldLedger()
  hs.settings.set("zhimo.natsume.ledger", { since = os.time() - 3600, entries = {} })
  require("plugins.natsume.ledger").reset()
end

local function todo() return { id = "a", title = "交报告" } end
-- 已经开始的日程：说出来时不带选项小卡
local function meetingNow()
  local t = os.time()
  return { id = "e", title = "周会", start = t - 60, ["end"] = t + 600 }
end

T.section("待办到点")

it("扩展没在跑：发一条系统通知，不算说过", function()
  local w = world({ present = false })
  w.R.fire(todo())
  w.run()
  same(w.notes, { { title = "到点了", text = "交报告" } })
  eq(w.said("交报告"), 0)
  w.done()
end)

it("扩展在跑：出气泡，不发通知", function()
  local w = world()
  w.R.fire(todo())
  eq(w.said("到点了：交报告"), 1)
  eq(#w.notes, 0)
  w.done()
end)

it("发过通知以后扩展才起来：不补发第二次，也不补气泡", function()
  local w = world({ present = false })
  w.R.fire(todo())
  w.present = true
  w.poll()
  w.run()
  w.holdExpires()
  eq(#w.notes, 1)
  eq(w.said("交报告"), 0)
  w.done()
end)

it("打游戏时到点、扩展没在跑：出游戏补说时发一条通知，攒着到期的兜底不再发第二条", function()
  local w = world({ present = false })
  w.items = { todo() }
  w.desktop.test.game(true)
  w.R.fire(todo())
  eq(#w.notes, 0, "打游戏时不发")
  w.desktop.test.game(false)
  w.run()
  eq(#w.notes, 1, "出游戏后")
  w.holdExpires()
  eq(#w.notes, 1, "到期以后")
  w.done()
end)

T.section("日程提醒")

it("扩展没在跑：发一条系统通知", function()
  local w = world({ present = false })
  w.desktop.test.event(meetingNow())
  same(w.notes, { { title = "日程提醒", text = "周会 已经开始了。" } })
  w.done()
end)

it("扩展在跑：出气泡，不发通知", function()
  local w = world()
  w.desktop.test.event(meetingNow())
  w.run()
  eq(w.said("周会"), 1)
  eq(#w.notes, 0)
  w.done()
end)

it("勿扰时扩展没在跑：照旧不发", function()
  local w = world({ present = false })
  w.desktop.test.flags.focus = true
  w.desktop.test.event(meetingNow())
  eq(#w.notes, 0)
  w.done()
end)

it("你自己藏起她：日程照旧不发通知", function()
  hs.settings.set("zhimo.natsume.hidden", true)
  local w = world({ present = false })
  w.desktop.test.event(meetingNow())
  eq(#w.notes, 0)
  w.done()
end)

T.section("还没问到、问了不回")

it("薄壳还没看过扩展、控制口不存在：到点和日程当场发通知", function()
  local w = world({ present = false, look = false })
  w.R.fire(todo())
  w.run()
  w.desktop.test.event(meetingNow())
  same(w.notes, { { title = "到点了", text = "交报告" }, { title = "日程提醒", text = "周会 已经开始了。" } })
  w.done()
end)

it("扩展连得上、一直不回答：先不说；看了两次没回就归这边，这段里到点的补一条通知，只一条", function()
  local w = world({ mute = true, look = false })
  oldLedger()
  w.items = { overdue("a", "交报告") }
  w.look()
  w.R.fire(w.items[1])
  w.run()
  eq(#w.notes, 0, "第一次问了还没回")
  w.look()
  w.run()
  eq(#w.notes, 0, "第二次问了还没回")
  w.look()
  w.run()
  same(w.notes, { { title = "到点了", text = "交报告" } })
  eq(w.said("交报告"), 0)
  w.look()
  w.run()
  w.holdExpires()
  eq(#w.notes, 1)
  w.done()
end)

it("接管以后扩展不回话了：同样归这边，到点的发一条通知", function()
  local w = world({ moved = { "reminders", "calendar" } })
  oldLedger()
  w.items = { overdue("a", "交报告") }
  w.R.fire(w.items[1])
  eq(#w.notes, 0, "归扩展时这边不出")
  w.mute = true
  for _ = 1, 3 do w.look(); w.run() end
  same(w.notes, { { title = "到点了", text = "交报告" } })
  eq(w.said("交报告"), 0)
  w.done()
end)

T.section("扩展中途退出、又起来")

it("中途退出：扩展说过的不再出，没说过的这边发一条通知，一条不漏、不重", function()
  local w = world({ moved = { "reminders", "calendar" } })
  local Ledger = require("plugins.natsume.ledger")
  oldLedger()
  w.items = { overdue("a", "交报告"), overdue("b", "取快递") }
  local meeting = meetingNow()
  w.R.fire(w.items[1])
  w.desktop.test.event(meeting)
  w.event('{"v":1,"event":"reminded","h":"' .. Ledger.hash("r", "b", w.items[2].due) .. '","t":' .. os.time() .. '}')
  eq(#w.notes, 0, "归扩展时这边不出")
  w.present = false
  w.look()
  w.run()
  w.desktop.test.event(meeting)
  same(w.notes, { { title = "到点了", text = "交报告" }, { title = "日程提醒", text = "周会 已经开始了。" } })
  w.look()
  w.run()
  w.holdExpires()
  eq(#w.notes, 2)
  w.done()
end)

it("又起来：退出期间这边发过的交给它，这边不再发、不说", function()
  local w = world({ moved = { "reminders", "calendar" } })
  oldLedger()
  w.present = false
  w.look()
  w.items = { overdue("a", "交报告") }
  local meeting = meetingNow()
  w.R.fire(w.items[1])
  w.run()
  w.desktop.test.event(meeting)
  eq(#w.notes, 2)
  w.present = true
  w.look()
  eq(w.handedOver(), 2)
  w.R.fire(w.items[1])
  w.desktop.test.event(meeting)
  w.run()
  w.holdExpires()
  eq(#w.notes, 2)
  eq(w.said("交报告") + w.said("周会"), 0)
  w.done()
end)

T.section("身体归 Hammerspoon")

it("她看不见也不算 bodyGone：闸门照旧", function()
  local w = world({ body = "hammerspoon" })
  eq(w.desktop.status().bodyGone, false)
end)

T.done()

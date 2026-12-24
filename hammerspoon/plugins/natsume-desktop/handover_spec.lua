-- 状态观察搬进扩展（PRO-1251）：扩展接管了哪一项，这边哪一项就不起；remote.lua 是这边给扩展的那几样。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok, same = T.it, T.eq, T.ok, T.same

local G = require("plugins.natsume-desktop.gate")
local L = require("plugins.natsume-desktop.lines")
local R = require("plugins.natsume-desktop.remote")

local function at(h, m, d) return os.time({ year = 2026, month = 11, day = d or 2, hour = h, min = m or 0, sec = 0 }) end

-- 假 D：记 say 了什么、发了什么事件；owned 是「扩展接管了的项」。
local function fakeD(now, owned, cfg)
  local w = { said = {}, state = {}, on = {}, cmd = {}, emitted = {}, timers = {}, services = {}, now = now }
  local C = {
    state = function(k, v) if v == nil then return w.state[k] end; w.state[k] = v end,
    keep = function(o) return o end, drop = function() end,
    after = function(seconds, fn) local t = { seconds = seconds, fn = fn, stop = function() end }; w.timers[#w.timers + 1] = t; return t end,
    use = function(name) return w.services[name] end,
    on = function(ev, fn) w.cmd[ev] = fn end,
    emit = function(ev, ...) w.emitted[#w.emitted + 1] = { ev, ... } end,
  }
  w.D = { L = L, ctx = C, flags = {}, cfg = cfg or {}, gate = G.new(3), now = function() return w.now end, log = function() end,
    actRecent = function() return true end,
    on = function(ev, fn) w.on[ev] = fn end,
    emit = function(ev, ...) w.emitted[#w.emitted + 1] = { ev, ... } end,
    say = function(kind, pose, text) w.said[#w.said + 1] = { kind = kind, pose = pose, text = text } end,
    owned = owned and function(item) return owned[item] == true end or nil }
  return w
end

T.section("接管了的项这边不起")

it("unlock：解锁、走开回来都不打招呼、不说回来了，也不记当天；没接管照旧", function()
  hs.caffeinate.sessionProperties = function() return {} end
  local U = require("plugins.natsume-desktop.watch.unlock")
  local w = fakeD(at(8, 30), { unlock = true }, { backAfter = 10 })
  U.start(w.D)
  U.test.unlock(3600)
  U.test.greet()
  U.idle(700); U.idle(1)
  w.state.greetDay = "2026-11-02"
  U.test.unlock(3600)
  U.idle(700); U.idle(1)
  eq(#w.said, 0); eq(#w.timers, 0)
  local v = fakeD(at(8, 30), nil, { backAfter = 10 })
  U.start(v.D)
  U.test.greet()
  eq(v.state.greetDay, "2026-11-02"); eq(#v.timers, 1)
end)

it("sitting：不提久坐、不催睡；「喝茶」照旧，并告诉扩展重新计；摸她时按扩展说的刚提醒过没有", function()
  local W = require("plugins.natsume-desktop.watch.sitting")
  local w = fakeD(at(10, 0), { sitting = true }, { sitMinutes = 45, bedtime = "00:30", tea = true })
  W.start(w.D)
  w.on.tick(5); w.now = at(11, 0); w.on.tick(40)
  w.now = at(0, 40, 3); w.on.tick(5)
  eq(#w.said, 0)
  w.cmd["natsume.command"]("tea")
  eq(#w.said, 1); eq(w.said[1].kind, "tea"); eq(w.said[1].text, L.teaMenu)
  W.reset()
  same(w.emitted, { { "desktop.deskEvent", "tea" }, { "desktop.deskEvent", "sit-reset" } })
  eq(W.nagged(), false)
  w.D.remoteNag = { sit = true }
  eq(W.nagged(), true)
end)

it("sitting 没接管：不往扩展发事件，久坐照旧说", function()
  local W = require("plugins.natsume-desktop.watch.sitting")
  local w = fakeD(at(10, 0), {}, { sitMinutes = 45, bedtime = "00:30" })
  W.start(w.D)
  w.on.tick(5); w.now = at(11, 0); w.on.tick(40)
  W.reset()
  eq(#w.said, 1); eq(w.said[1].kind, "sit")
  eq(#w.emitted, 0)
end)

it("meal：不问午饭、回来也不问吃的什么；没接管照旧", function()
  local Me = require("plugins.natsume-desktop.watch.meal")
  local w = fakeD(at(13, 40), { meal = true }, { lunch = "11:30-13:30" })
  Me.start(w.D)
  w.on.tick(40)
  eq(#w.said, 0)
  w.now = at(12, 30)
  eq(w.D.mealBack(3600), nil)
  eq(Me.nagged(), false)
  w.D.remoteNag = { meal = true }
  eq(Me.nagged(), true)
  local v = fakeD(at(12, 30), {}, { lunch = "11:30-13:30" })
  Me.start(v.D)
  eq(v.D.mealBack(3600), L.mealBack)
end)

it("battery：接管了不说，只记下电量；没接管照旧", function()
  local B = require("plugins.natsume-desktop.watch.battery")
  local real = hs.battery
  hs.battery = { percentage = function() return 50 end, powerSource = function() return "Battery Power" end,
    watcher = { new = function() return { start = function(self) return self end } end } }
  local w = fakeD(at(10, 0), { battery = true })
  B.start(w.D)
  B.test.set(25, false); B.test.battery(15, false); B.test.battery(15, true)
  eq(#w.said, 0)
  local v = fakeD(at(10, 0), {})
  B.start(v.D)
  B.test.set(25, false); B.test.battery(15, false)
  eq(#v.said, 1); eq(v.said[1].text, L.battery(20))
  hs.battery = real
end)

it("net：接管了不发确认请求；耳机、外接屏那几句还在这边", function()
  local Nw = require("plugins.natsume-desktop.watch.net")
  local realNet, realScreen, realHttp = hs.network, hs.screen, hs.http
  local asked, screens, onScreens = 0, { "a" }, nil
  hs.network = { reachability = { internet = function() return nil end } }
  hs.screen = { allScreens = function()
    local out = {}
    for i, id in ipairs(screens) do out[i] = { getUUID = function() return id end } end
    return out
  end, watcher = { new = function(fn) onScreens = fn; return { start = function(s) return s end } end } }
  hs.http = { asyncGet = function() asked = asked + 1 end }
  local function run(owned)
    local w = fakeD(at(10, 0), owned, { net = true, devices = true })
    w.D.outProbe = { subscribe = function() end }
    screens = { "a" }
    Nw.start(w.D)
    Nw.test.changed()
    w.timers[#w.timers].fn()
    screens = { "a", "b" }
    onScreens()
    return w
  end
  local w = run({ net = true })
  eq(asked, 0)
  eq(#w.said, 1); eq(w.said[1].text, "接上外接屏了。")
  run({})
  eq(asked, 1)
  hs.network, hs.screen, hs.http = realNet, realScreen, realHttp
end)

T.section("remote.lua：扩展问这边的几样")

it("日程裁短：只留没过一天的、最早的 20 个，标题和地点截短", function()
  local now = at(9, 0, 3)
  local items = { { start = at(10, 0, 1), ["end"] = at(11, 0, 1), title = "前天的" } }
  for i = 25, 1, -1 do items[#items + 1] = { start = now + i * 60, title = string.rep("长", 50), loc = "教室", allDay = false, link = "https://meet" } end
  local out = R.events(items, now)
  eq(#out, R.MAX_EVENTS)
  eq(out[1].start, now + 60); eq(utf8.len(out[1].title), R.TITLE_CHARS); eq(out[1].loc, "教室")
  eq(out[1].allDay, nil); eq(out[1].link, true)
end)

it("记当天：只认那几个键和日期", function()
  local w = fakeD(at(10, 0))
  local remote = R.new(w.D)
  remote.mark("greetDay", "2026-11-02")
  remote.mark("meal.lunch", "2026-11-02")
  remote.mark("hidden", "2026-11-02")
  remote.mark("bedDay", "昨天")
  remote.mark("teaDay", nil)
  same(w.state, { greetDay = "2026-11-02", ["meal.lunch"] = "2026-11-02" })
end)

it("扩展说了一句：这边也记数、隔开下一句；打招呼接上第二个气泡；吃饭和出门回来写进聊天记录", function()
  local w = fakeD(at(10, 0))
  local held, follow, lines = 0, 0, {}
  w.D.holdNext = function() held = held + 1 end
  w.D.followUpNow = function() follow = follow + 1 end
  w.services.chat = { herLine = function(text) lines[#lines + 1] = text end }
  local remote = R.new(w.D)
  remote.said("greet")
  remote.said("meal", "……午饭呢？")
  remote.said("outBack", "回来了。看牙顺利吗？")
  remote.said("back", "回来了。")
  eq(held, 4); eq(follow, 1)
  same(lines, { "……午饭呢？", "回来了。看牙顺利吗？" })
  eq(#w.emitted, 4); eq(w.emitted[1][1], "said"); eq(w.emitted[1][2], "greet")
  eq(w.D.gate:count(w.now), 4, "算进这一小时的开口数")
  remote.nag(true, nil)
  same(w.D.remoteNag, { sit = true, meal = false })
end)

it("不出声的理由：只有这边看得见的那些", function()
  local w = fakeD(at(10, 0))
  local remote = R.new(w.D)
  local f = remote.flags()
  eq(f.busy, false); eq(f.chatOpen, false); eq(f.wechatNight, true)
  w.D.flags.meeting, w.D.flags.studying = true, true
  w.services.chat = { visible = function() return true end }
  f = remote.flags()
  eq(f.meeting, true); eq(f.studying, true); eq(f.busy, true); eq(f.chatOpen, true)
  w.services.chat = nil
  w.services.listen = { busy = function() return true end }
  eq(remote.flags().busy, true)
end)

it("设置：原样给扩展，默认和这边一样", function()
  local w = fakeD(at(10, 0), nil, { greet = false, backAfter = 10, bedtime = "01:00", sitMinutes = 50, lunch = "12:00-13:00", perHour = 3,
    lineOverrides = { sit = "起来。" } })
  local c = R.new(w.D).config()
  eq(c.greet, false); eq(c.backAfter, 10); eq(c.bedtime, "01:00"); eq(c.dinner, ""); eq(c.speak, false); eq(c.speakGreet, true)
  eq(c.battery, true); eq(c.tea, true); eq(c.waitTyping, true)
  same(c.lineOverrides, { sit = "起来。" })
end)

it("问到时给：打招呼和回来给日程；催睡还给今天的账、微信是不是在前台", function()
  local w = fakeD(at(0, 40, 3), nil, {})
  w.D.tally = function() return "今天专注了 75 分钟。" end
  w.D.w = { wechat = { front = function() return true end } }
  local remote = R.new(w.D)
  local got
  remote.facts("bed", function(f) got = f end)
  same(got, { tally = "今天专注了 75 分钟。", wechatChat = true })
  w.services.calendar = { events = function(cb) cb({ { start = at(10, 0, 3), title = "组会" } }) end }
  remote.facts("greet", function(f) got = f end)
  eq(got.tally, nil); eq(got.wechatChat, nil); eq(got.events[1].title, "组会")
  w.services.calendar = { events = function(cb) cb({}) end }
  remote.facts("back", function(f) got = f end)
  same(got, {})
end)

T.done()

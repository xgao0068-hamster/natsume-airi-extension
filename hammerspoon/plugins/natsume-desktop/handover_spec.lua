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
    state = function(k, ...) if select("#", ...) == 0 then return w.state[k] end; w.state[k] = ... end,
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
    owned = owned and function(item) return owned[item] == true end or nil,
    taken = owned and function(item) return owned[item] == true end or nil }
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

T.section("第二部分：game、apps、meeting、volume、screen、focus")

local TERM = "com.apple.Terminal"
local function frontApp(bid) return function() return { bundleID = function() return bid end, name = function() return bid end } end end
local function runTimers(w) for _, t in ipairs(w.timers) do t.fn() end end

it("game：接管了不看前台；扩展说了才置上，desktop.game 照发、switches() 照旧拿得到；没接管照旧", function()
  local Ga = require("plugins.natsume-desktop.watch.game")
  local realFront = hs.application.frontmostApplication
  hs.application.frontmostApplication = frontApp("sh.ppy.osu.lazer")
  local function run(owned)
    local w = fakeD(at(10, 0), owned)
    w.D.G, w.D.category = G, function() return nil end
    Ga.start(w.D)
    return w
  end
  eq(run({}).D.flags.game, true)
  local w = run({ game = true })
  eq(w.D.flags.game, false)
  w.D.w = { game = Ga }
  local remote = R.new(w.D)
  remote.state({ game = true })
  eq(G.switches(w.D.flags).game, true)
  remote.state({ game = false })
  eq(G.switches(w.D.flags).game, false)
  same(w.emitted, { { "desktop.game", true }, { "game", true }, { "desktop.game", false }, { "game", false } })
  hs.application.frontmostApplication = realFront
end)

it("apps：接管了不按前台置标志，最近用过的应用照记；扩展说了才置上，出来时补说", function()
  local Ap = require("plugins.natsume-desktop.watch.apps")
  local realFront = hs.application.frontmostApplication
  hs.application.frontmostApplication = frontApp(TERM)
  local w = fakeD(at(10, 0), { apps = true }, { perApp = true, appModes = { [TERM] = "quiet" } })
  local flushed = 0
  w.D.G, w.D.flushBacklog = G, function() flushed = flushed + 1 end
  Ap.start(w.D)
  eq(w.D.flags.appQuiet, nil)
  eq(Ap.recent()[1].id, TERM)
  w.D.w = { apps = Ap }
  local remote = R.new(w.D)
  remote.state({ appQuiet = true, appMore = false })
  eq(w.D.flags.appQuiet, true); eq(flushed, 0)
  remote.state({ appQuiet = false, appMore = true })
  eq(w.D.flags.appQuiet, false); eq(w.D.flags.appMore, true); eq(flushed, 1)
  local v = fakeD(at(10, 0), {}, { perApp = true, appModes = { [TERM] = "quiet" } })
  v.D.G = G
  Ap.start(v.D)
  eq(v.D.flags.appQuiet, true)
  hs.application.frontmostApplication = realFront
end)

-- 一个一直在用的摄像头
local function withCamera(fn)
  local realCamera, realAudio = hs.camera, hs.audiodevice
  local camera = { isInUse = function() return true end, name = function() return "测试摄像头" end,
    setPropertyWatcherCallback = function() end, startPropertyWatcher = function() end, stopPropertyWatcher = function() end }
  hs.camera = { allCameras = function() return { camera } end, setWatcherCallback = function() end,
    startWatcher = function() end, stopWatcher = function() end }
  hs.audiodevice = { defaultInputDevice = function() return nil end,
    watcher = { setCallback = function() end, start = function() end, stop = function() end } }
  fn(require("plugins.natsume-desktop.watch.meeting"))
  hs.camera, hs.audiodevice = realCamera, realAudio
end

it("meeting：接管了自己不判、不说；扩展说的照旧进 desktop.meeting()、一直在听、微信未读", function()
  withCamera(function(M)
    local w = fakeD(at(10, 0), { meeting = true })
    w.D.wechatTake = function() return "刚才微信来了 2 条。" end
    M.start(w.D)
    M.changed()
    runTimers(w)
    eq(#w.said, 0); eq(w.D.flags.meeting, nil)
    w.D.w = { meeting = M }
    local remote = R.new(w.D)
    w.timers = {}
    remote.state({ meeting = true })
    eq(w.D.flags.meeting, true)                       -- desktop.meeting() 读的就是它
    eq(remote.flags().meeting, true)
    remote.state({ meeting = true })
    remote.state({ meeting = false })
    eq(w.D.flags.meeting, false)
    same(w.emitted, { { "natsume.meeting", true }, { "meeting", true }, { "natsume.meeting", false } })
    eq(#w.said, 0)
    runTimers(w)                                      -- 让扩展的「开完了？」先出
    eq(#w.said, 1); eq(w.said[1].kind, "wechatReport"); eq(w.said[1].text, "刚才微信来了 2 条。")
  end)
end)

it("meeting：扩展丢了接管，这边接着自己看；开会自测改发给扩展", function()
  withCamera(function(M)
    local owned = { meeting = true }
    local w = fakeD(at(10, 0), owned)
    M.start(w.D)
    M.test.camera(true); M.test.camera(false)
    same(w.emitted, { { "desktop.deskEvent", "meeting-test-on" }, { "desktop.deskEvent", "meeting-test-off" } })
    eq(w.D.flags.meeting, nil)
    owned.meeting = nil
    w.timers = {}
    M.handover()
    runTimers(w)
    eq(w.D.flags.meeting, true)
  end)
end)

it("meeting：她自己占着麦克风（录音、一直在听）时，这边说得出来给扩展", function()
  withCamera(function(M)
    local w = fakeD(at(10, 0), { meeting = true })
    M.start(w.D)
    w.now = w.now + 60
    eq(w.D.micSelf(), false)
    w.services.listen = { busy = function() return true end }
    eq(w.D.micSelf(), true)
  end)
end)

it("focus：接管了不读文件；扩展说了才置上，desktop.dnd 照发、switches() 照旧拿得到", function()
  local Fo = require("plugins.natsume-desktop.watch.focus")
  local realDir, realFile = Fo.dir, Fo.file
  Fo.dir = T.tmp .. "/focus-dir"
  Fo.file = Fo.dir .. "/focus"
  hs.fs.mkdir(Fo.dir)
  local f = assert(io.open(Fo.file, "w")); f:write("on\n"); f:close()
  local v = fakeD(at(10, 0), {})
  Fo.start(v.D)
  eq(v.D.flags.focus, true)
  local w = fakeD(at(10, 0), { focus = true })
  Fo.start(w.D)
  eq(w.D.flags.focus, nil)
  w.D.w = { focus = Fo }
  local remote = R.new(w.D)
  remote.state({ focus = true })
  eq(G.switches(w.D.flags).dnd, true)
  remote.state({ focus = false })
  eq(G.switches(w.D.flags).dnd, false)
  same(w.emitted, { { "focus", true }, { "desktop.dnd", true }, { "focus", false }, { "desktop.dnd", false } })
  Fo.dir, Fo.file = realDir, realFile
end)

it("volume：接管了这边不比划；没接管照旧", function()
  local V = require("plugins.natsume-desktop.watch.volume")
  local realAudio = hs.audiodevice
  local volume, changed = 30, nil
  hs.audiodevice = { defaultOutputDevice = function()
    return { outputVolume = function() return volume end, outputMuted = function() return false end,
      watcherCallback = function(_, fn) changed = fn end, watcherStart = function() end, watcherStop = function() end }
  end }
  local function run(owned)
    volume = 30
    local w = fakeD(at(10, 0), owned)
    local acted = {}
    w.D.act = function(_, name) acted[#acted + 1] = name end
    w.D.outProbe = { subscribe = function(fn) fn({}) end }
    V.start(w.D)
    volume = 60
    changed("uid", "vmvc")
    runTimers(w)
    return acted
  end
  same(run({ volume = true }), {})
  same(run({}), { "volUpMid" })
  hs.audiodevice = realAudio
end)

it("screen：接管了深浅外观不比划；解锁和屏幕都归扩展时挡光也归它，只接管一样时照旧", function()
  local Sc = require("plugins.natsume-desktop.watch.screen")
  local realNotify, realBright, realStyle = hs.distributednotifications, hs.brightness, hs.host.interfaceStyle
  local themeChanged
  hs.distributednotifications = { new = function(fn) themeChanged = fn; return { start = function(self) return self end } end }
  hs.brightness = { get = function() return nil end }
  hs.host.interfaceStyle = function() return "Dark" end
  local function run(owned)
    local w = fakeD(at(10, 0), owned)
    local acted = {}
    w.D.act = function(_, name) acted[#acted + 1] = name end
    Sc.start(w.D)
    themeChanged()
    w.on.unlockedQuiet()
    runTimers(w)
    return acted
  end
  same(run({ screen = true, unlock = true }), {})
  same(run({ screen = true }), { "screenBright" })
  same(run({}), { "screenDim", "screenBright" })
  hs.distributednotifications, hs.brightness, hs.host.interfaceStyle = realNotify, realBright, realStyle
end)

it("开会和录音的那一项、这几项的开关，只在接管了第二部分的某一项时给（旧扩展不认多出来的键）", function()
  local cfg = { meeting = false, appModes = { [TERM] = "quiet", ["com.example.x"] = "loud" } }
  local w = fakeD(at(10, 0), { net = true }, cfg)
  eq(R.new(w.D).flags().micSelf, nil)
  local c = R.new(w.D).config()
  eq(c.meeting, nil); eq(c.perApp, nil); eq(c.appModes, nil)
  local v = fakeD(at(10, 0), { meeting = true }, cfg)
  v.D.micSelf = function() return true end
  eq(R.new(v.D).flags().micSelf, true)
  local d = R.new(v.D).config()
  eq(d.meeting, false); eq(d.focus, true); eq(d.perApp, true); eq(d.volume, true); eq(d.screen, true)
  same(d.appModes, { [TERM] = "quiet" })
end)

it("osu：打歌时动不动的设置，只在接管了 osu 时给（旧扩展不认多出来的键）", function()
  local cfg = { osuMove = false }
  eq(R.new(fakeD(at(10, 0), { meeting = true }, cfg).D).config().osuMove, nil)
  eq(R.new(fakeD(at(10, 0), { osu = true }, cfg).D).config().osuMove, false)
  eq(R.new(fakeD(at(10, 0), { osu = true }, {}).D).config().osuMove, true)
end)

it("shell：接管了不说；没接管照旧", function()
  local Sh = require("plugins.natsume-desktop.watch.shell")
  local realFront = hs.application.frontmostApplication
  hs.application.frontmostApplication = frontApp("com.apple.finder")
  local w = fakeD(at(10, 0), { shell = true }, { shellSeconds = 30 })
  Sh.start(w.D)
  Sh.test.line("make", 40, 0)
  eq(#w.said, 0)
  local v = fakeD(at(10, 0), {}, { shellSeconds = 30 })
  Sh.start(v.D)
  Sh.test.line("make", 40, 0)
  eq(#v.said, 1); eq(v.said[1].kind, "shell"); eq(v.said[1].text, "跑完了：make，40 秒。")
  hs.application.frontmostApplication = realFront
end)

it("claude：接管了不说、不起合并的计时；接管期间只记开始时间，收回来时时长还对", function()
  local Cl = require("plugins.natsume-desktop.watch.claude")
  local owned = { claude = true }
  local w = fakeD(at(10, 0), owned, { claudeWait = true, claudeSeconds = 60 })
  Cl.start(w.D)
  Cl.test.line({ ev = "wait", session = "s1", project = "demo" })
  Cl.test.line({ ev = "start", session = "s2", t = at(10, 0) })
  Cl.test.line({ ev = "done", session = "s3", project = "demo" })
  eq(#w.said, 0); eq(#w.timers, 0)
  owned.claude = nil
  w.now = at(10, 5)
  Cl.test.line({ ev = "done", session = "s2", project = "demo", t = at(10, 5) })
  runTimers(w)
  eq(#w.said, 1); eq(w.said[1].text, "Claude 做完了：demo，5 分。")
end)

it("files：接管了下载、截图都不说、不做动作；没接管照旧", function()
  local Fi = require("plugins.natsume-desktop.watch.files")
  local realExecute, realAttributes, realDir = hs.execute, hs.fs.attributes, hs.fs.dir
  hs.execute = function() return "" end
  hs.fs.dir = function() return function() return nil end end   -- 不读本机的下载和桌面
  local function run(owned)
    local w = fakeD(at(10, 0), owned)
    local acted = {}
    w.D.act = function(_, name) acted[#acted + 1] = name end
    hs.fs.attributes = realAttributes
    Fi.start(w.D)
    Fi.test.download({ "a.zip" })
    hs.fs.attributes = function() return { mode = "file", ino = 7, dev = 1, size = 5, creation = w.now, modification = w.now } end
    Fi.test.shot("/home/user/Desktop/Screenshot 1.png")
    runTimers(w)
    return w.said, acted
  end
  local said, acted = run({ files = true })
  eq(#said, 0); eq(#acted, 0)
  said, acted = run({})
  eq(#said, 2); eq(said[1].kind, "download"); eq(said[2].kind, "shot"); same(acted, { "screenshot" })
  hs.execute, hs.fs.attributes, hs.fs.dir = realExecute, realAttributes, realDir
end)

it("tail：这份日志归扩展时读完不清空", function()
  local Tl = require("plugins.natsume-desktop.tail")
  local path = T.tmp .. "/handover-tail.log"
  local function write(text) local f = assert(io.open(path, "w")); f:write(text); f:close() end
  local function size() local f = assert(io.open(path, "r")); local n = f:seek("end"); f:close(); return n end
  write("")
  local mine = false
  local read = Tl.new(path, function() end, 8, function() return mine end)
  write('{"cmd":"make"}\n')
  read()
  eq(size(), 15)
  mine = true
  write('{"cmd":"make"}\n{"cmd":"make"}\n')
  read()
  eq(size(), 0)
end)

it("命令、Claude、下载截图的设置，只在接管了那一项时给（旧扩展不认多出来的键）", function()
  local none = R.new(fakeD(at(10, 0), { net = true }, {}).D).config()
  eq(none.shellSeconds, nil); eq(none.claudeSeconds, nil); eq(none.downloads, nil)
  local c = R.new(fakeD(at(10, 0), { shell = true, claude = true, files = true }, { shots = false }).D).config()
  eq(c.shellSeconds, 30); eq(c.claudeWait, true); eq(c.claudeSeconds, 60)
  eq(c.downloads, true); eq(c.shots, false); eq(c.osuMaps, true)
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

it("greeting and bedtime skip cached answers while a return keeps them", function()
  local w = fakeD(at(8))
  local remote, reply, reads = R.new(w.D), nil, 0
  local answers = {}
  w.services.calendar = { events = function(cb, fresh)
    reads = reads + 1
    if not fresh then cb({ { start = at(9) } }) end
    reply = cb
  end }
  local function ask(what)
    answers = {}
    remote.facts(what, function(f)
      if what == "bed" and f.events then eq(f.freshBed, true) end
      answers[#answers + 1] = f.events and f.events[1].start or false
    end, { freshBed = what == "bed" })
  end
  ask("greet")
  same(answers, {})
  reply({ { start = at(10) } })
  same(answers, { at(10) })
  ask("greet")
  reply(nil, "timeout")
  same(answers, { false })
  ask("greet")
  reply({})
  same(answers, { false })
  ask("bed")
  same(answers, {})
  reply({ { start = at(10) } })
  same(answers, { at(10) })
  ask("bed")
  reply(nil, "timeout")
  same(answers, { false })
  ask("bed")
  reply({ { start = at(9) } }, "timeout")
  same(answers, { false })
  ask("bed")
  reply({ {}, { start = at(10) } })
  same(answers, { false })
  ask("back")
  same(answers, { at(9) })
  eq(reads, 8)
  local legacy
  remote.facts("bed", function(f) legacy = f end)
  reply({ { start = at(10) } })
  eq(legacy.freshBed, nil)
  eq(legacy.events[1].start, at(10))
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

T.section("PRO-1328 第二部分：osu! 小结、专注、今日账、连着报错")

it("study：接管了的时候口令只往扩展发事件、这边不计时；正在走的那一轮交过去，收回来接着走", function()
  local St = require("plugins.natsume-desktop.watch.study")
  local owned = {}
  local w = fakeD(at(10, 0), owned, {})
  St.start(w.D)
  St.file = T.tmp .. "/handover-focus.json"                  -- 到点记的那一条不写进本机的缓存
  w.cmd["natsume.command"]("study:25")
  local due = at(10, 25)
  eq(w.state.study.at, due); eq(#w.said, 1)
  owned.study = true
  w.emitted = {}
  St.handover()
  same(w.emitted[#w.emitted], { "desktop.deskKeep", { study = { at = due, min = 25 } } })
  runTimers(w)
  eq(#w.said, 1, "到点由扩展说")
  w.emitted = {}
  w.cmd["natsume.command"]("study:50")
  w.cmd["natsume.command"]("studyStop")
  same(w.emitted, { { "desktop.deskEvent", "study-begin", 50 }, { "desktop.deskEvent", "study-stop" } })
  eq(#w.said, 1)
  St.keep({ at = at(10, 50), min = 50 })
  eq(w.state.study.at, at(10, 50))
  owned.study = nil
  St.handover()
  eq(w.D.flags.studying, true)
  w.now = at(10, 50)
  w.timers[#w.timers].fn()
  eq(#w.said, 2); eq(w.said[2].kind, "studyDone")
end)

it("study：重载以后不把这边的旧副本再交一次；收回来时过了点的照以前只说那句", function()
  local St = require("plugins.natsume-desktop.watch.study")
  local owned = { study = true }
  local w = fakeD(at(10, 0), owned, {})
  w.state.studyWithExtension = true
  w.state.study = { at = at(9, 50), min = 25 }
  St.start(w.D)
  St.handover()
  eq(#w.emitted, 0, "扩展手里的不被旧副本换掉")
  St.apply(true)
  owned.study = nil
  St.handover()
  eq(w.D.flags.studying, false)
end)

it("study：扩展要弹卡时这边弹，点了哪个告诉扩展；弹不出来算收起", function()
  local St = require("plugins.natsume-desktop.watch.study")
  local w = fakeD(at(10, 25), { study = true }, {})
  local card
  w.D.choice = { open = function(_, o) card = o; return {} end, shown = function() return true end, close = function() end }
  St.start(w.D)
  St.card()
  card.onPick("more10"); card.onGone()
  same(w.emitted, { { "desktop.deskEvent", "study-more" } })
  w.D.choice.open = function() return nil end
  St.card()
  same(w.emitted[#w.emitted], { "desktop.deskEvent", "study-gone" })
end)

it("osuday：接管了不记时间、不说小结，读到哪了交过去；攒着的日程名和催睡按扩展问的整理", function()
  local O = require("plugins.natsume-desktop.watch.osu")
  local realDir, realFile = O.dir, O.histFile
  O.dir, O.histFile = T.tmp .. "/osu-logs", T.tmp .. "/osu-history.json"
  local w = fakeD(at(22, 0), { osuday = true }, {})
  w.state.osuLog = { path = O.dir .. "/1.runtime.log", offset = 40 }
  w.D.w = {}
  O.start(w.D)
  O.handover()
  same(w.emitted[1], { "desktop.deskKeep", { cursor = { file = "1.runtime.log", offset = 40 } } })
  w.on.game(true); w.now = at(23, 0); w.on.game(false)
  eq(w.state.osuDay, nil)
  local flushed = 0
  O.leaving(function() flushed = flushed + 1 end)
  runTimers(w)
  eq(flushed, 1); eq(#w.said, 0)
  O.keep({ file = "2.runtime.log", offset = 9 })
  eq(w.state.osuLog.path, O.dir .. "/2.runtime.log"); eq(w.state.osuLog.offset, 9)
  O.keep({ file = "../x", offset = 1 })
  eq(w.state.osuLog.offset, 9, "只认 osu! 的日志名")
  local bedded
  w.D.backlog = {
    { kind = "event", expire = at(22, 30), opts = { title = "组会" } },
    { kind = "bedtime", expire = at(23, 59), opts = { done = function(ok) bedded = ok end } },
  }
  same(O.sortFor(true, false), { missed = { "组会" }, bed = true })
  eq(#w.D.backlog, 0)
  O.summed()
  eq(bedded, true)
  O.dir, O.histFile = realDir, realFile
end)

it("osu 收回来时：这一天的数从记录里接着数", function()
  local O = require("plugins.natsume-desktop.watch.osu")
  local d = O.dayFrom({ days = { ["2026-11-02"] = { secs = 600, plays = { { passed = true, map = "a" }, { passed = false, map = "b" } } } } }, "2026-11-02")
  eq(d.n, 2); eq(d.pass, 1); eq(d.secs, 600); eq(d.fails.b, 1)
end)

it("tally：接管了不记时间，记下的数交过去、收回扩展记的；没接管照旧记", function()
  local Ta = require("plugins.natsume-desktop.watch.tally")
  local w = fakeD(at(10, 0), { tally = true }, {})
  w.state.useDay = { day = "2026-11-02", secs = 120 }
  Ta.start(w.D)
  w.on.tick(0)
  eq(w.state.useDay.secs, 120)
  Ta.handover()
  same(w.emitted[1], { "desktop.deskKeep", { use = { day = "2026-11-02", secs = 120 } } })
  Ta.keep({ day = "2026-11-02", secs = 300 })
  eq(w.state.useDay.secs, 300)
  local v = fakeD(at(10, 0), {}, {})
  Ta.start(v.D)
  v.on.tick(0)
  eq(v.state.useDay.secs, 10)
end)

it("AIRI 从头没在跑：问到之前压着的专注和时间，问到不在就在这边接着走、接着记", function()
  local St = require("plugins.natsume-desktop.watch.study")
  local Ta = require("plugins.natsume-desktop.watch.tally")
  local owned = { study = true, tally = true }             -- 还没问到：先压着
  local w = fakeD(at(10, 0), owned, {})
  w.D.taken = function() return false end
  w.state.study = { at = at(10, 25), min = 25 }
  St.start(w.D); Ta.start(w.D)
  w.on.tick(0)
  eq(#w.timers, 0); eq(w.state.useDay, nil)
  owned.study, owned.tally = nil, nil                      -- 看过了，扩展不在
  St.handover(); Ta.handover()
  w.on.tick(0)
  eq(#w.timers, 1); eq(w.timers[1].seconds, 25 * 60); eq(w.state.useDay.secs, 10)
  for _, e in ipairs(w.emitted) do eq(e[1] ~= "desktop.deskKeep", true, "没接管过，不交任何东西") end
end)

it("notice 归扩展时：这边不说那句；扩展要问大模型时照这边看到的问，只问一次", function()
  local No = require("plugins.natsume-desktop.watch.notice")
  local realFail = No.FAIL
  No.FAIL = T.tmp .. "/handover-fail.log"
  local w = fakeD(at(15, 0), { notice = true }, { notice = true, noticeErrors = 3 })
  local asked = {}
  w.services.ask = { ask = function(q) asked[#asked + 1] = q end }
  w.D.ctx.on = function() end
  No.start(w.D)
  No.test.fail(3, "cargo", 101)
  eq(#w.said, 0)
  No.askFail(); No.askFail()
  eq(#asked, 1); T.has(asked[1], "「cargo」")
  No.FAIL = realFail
end)

it("这几项的设置只在接管了时给；扩展发来的本机状态和请求转给对应的那个", function()
  local cfg = { osuSummary = false, osuWrist = 30 }
  local none = R.new(fakeD(at(10, 0), { net = true }, cfg).D).config()
  eq(none.osuSummary, nil); eq(none.focusMode, nil); eq(none.dayTally, nil)
  local c = R.new(fakeD(at(10, 0), { osuday = true, study = true, tally = true }, cfg).D).config()
  eq(c.osuSummary, false); eq(c.osuWrist, 30); eq(c.focusMode, true); eq(c.dayTally, true)
  local w = fakeD(at(10, 0), { study = true, notice = true }, {})
  local got = {}
  w.D.w = {
    study = { keep = function(s) got[#got + 1] = "keep:" .. s.at end, card = function() got[#got + 1] = "card" end,
      cardClose = function() got[#got + 1] = "close" end, chat = function() got[#got + 1] = "chat" end },
    notice = { askFail = function() got[#got + 1] = "ask" end },
    tally = { keep = function() got[#got + 1] = "tally" end },
  }
  w.D.stuck = function() return true end
  local remote = R.new(w.D)
  remote.keep("study", { at = 5 })
  remote.keep("use", {})                                  -- tally 没接管
  for _, what in ipairs({ "studyCard", "studyCardClose", "chat", "failAsk" }) do remote.request(what) end
  same(got, { "keep:5", "card", "close", "chat", "ask" })
  eq(remote.flags().stuck, true)
end)


T.section("第五批（PRO-1330）：菜单栏、按键、微信、窗口、耳机和外接屏")

-- 装着开关的假 eventtap：每个自己记开没开
local function fakeTaps()
  local taps = {}
  local real = hs.eventtap.new
  hs.eventtap.new = function(types, fn)
    local tap = { on = false, types = types, fn = fn }
    function tap:isEnabled() return self.on end
    function tap:start() self.on = true; return self end
    function tap:stop() self.on = false; return self end
    taps[#taps + 1] = tap
    return tap
  end
  return taps, function() hs.eventtap.new = real end
end

it("keys：接管了不挂监听；扩展丢了接管挂上，再接管又停；没接管照旧", function()
  local K = require("plugins.natsume-desktop.watch.keys")
  local taps, restore = fakeTaps()
  local owned = { keys = true }
  local w = fakeD(at(10, 0), owned)
  K.start(w.D)
  eq(#taps, 0); eq(K.test.enabled(), false)
  owned.keys = nil
  w.cmd["desktop.owned"]()
  eq(#taps, 1); eq(K.test.enabled(), true)
  owned.keys = true
  w.cmd["desktop.owned"]()
  eq(K.test.enabled(), false)
  K.start(fakeD(at(10, 0)).D)
  eq(K.test.enabled(), true)
  restore()
end)

it("打字节奏归扩展时（PRO-1340）：这边不数按键，像不像卡住听扩展的；扩展丢了接管又自己数", function()
  local No = require("plugins.natsume-desktop.watch.notice")
  local realFail = No.FAIL
  No.FAIL = T.tmp .. "/handover-typing.log"
  local taps, restore = fakeTaps()
  local owned = { notice = true, typing = true }
  local w = fakeD(at(10, 0), owned, { notice = true, noticeTyping = true })
  No.start(w.D)
  eq(#taps, 1); eq(taps[1]:isEnabled(), false)
  eq(w.D.stuck(), false)
  No.stuckThere(true)
  eq(w.D.stuck(), true)
  owned.typing = nil
  No.handover()
  eq(taps[1]:isEnabled(), true); eq(w.D.stuck(), false)
  owned.typing = true
  No.handover()
  eq(taps[1]:isEnabled(), false); eq(w.D.stuck(), false)
  restore()
  No.FAIL = realFail
end)

it("打字节奏归扩展时：不再发像卡住了，开关跟着给，扩展说的像卡住了转给 notice", function()
  local w = fakeD(at(10, 0), { notice = true, typing = true }, { noticeTyping = false })
  local got = {}
  w.D.w = { notice = { stuckThere = function(value) got[#got + 1] = value end } }
  w.D.stuck = function() return true end
  local remote = R.new(w.D)
  eq(remote.flags().stuck, nil)
  eq(remote.config().noticeTyping, false)
  remote.state({ stuck = true }); remote.state({ stuck = false }); remote.state({ game = false })
  same(got, { true, false })
  eq(R.new(fakeD(at(10, 0), { notice = true }, {}).D).config().noticeTyping, nil)
end)

it("wechat：接管了微信到前台不置标志；扩展说了才置上、解除时补说；扩展丢了按这边看到的前台算", function()
  local Wx = require("plugins.natsume-desktop.watch.wechat")
  local realWatcher, realFront = hs.application.watcher, hs.application.frontmostApplication
  local appEvent
  hs.application.watcher = { activated = 5, deactivated = 6, terminated = 2, new = function(fn)
    appEvent = fn
    return { start = function(self) return self end }
  end }
  hs.application.frontmostApplication = frontApp(Wx.BUNDLE)
  local owned = { wechat = true }
  local w = fakeD(at(10, 0), owned, {})
  local flushed = 0
  w.D.flushBacklog = function() flushed = flushed + 1 end
  Wx.start(w.D)
  appEvent(nil, 5)
  eq(Wx.front(), true); eq(w.D.flags.wechat, nil)
  w.D.w = { wechat = Wx }
  local remote = R.new(w.D)
  remote.state({ wechat = true })
  eq(w.D.flags.wechat, true)
  remote.state({ wechat = false })
  eq(w.D.flags.wechat, false); eq(flushed, 1)
  owned.wechat = nil
  Wx.handover()
  eq(w.D.flags.wechat, true)
  local v = fakeD(at(10, 0), {}, {})
  Wx.start(v.D)
  appEvent(nil, 5)
  eq(v.D.flags.wechat, true)
  hs.application.watcher, hs.application.frontmostApplication = realWatcher, realFront
end)

it("window：接管了挤窗口的监听不开；扩展丢了接管开上，打游戏时照旧停着", function()
  local Win = require("plugins.natsume-desktop.watch.window")
  local taps, restore = fakeTaps()
  local realSpaces, realElement, realWatcher, realEvery = hs.spaces, hs.uielement, hs.application.watcher, hs.timer.doEvery
  local function watcher() return { start = function(self) return self end, stop = function() end } end
  local E = hs.eventtap.event.types
  local oldTypes = { E.leftMouseDown, E.leftMouseUp, E.leftMouseDragged }
  E.leftMouseDown, E.leftMouseUp, E.leftMouseDragged = 1, 2, 6
  hs.spaces = { watcher = { new = watcher } }
  hs.uielement = { watcher = { elementDestroyed = 1, windowMinimized = 2, windowMoved = 3, windowResized = 4 } }
  hs.application.watcher = { new = watcher }
  hs.timer.doEvery = watcher
  local function push()
    for _, tap in ipairs(taps) do if #tap.types == 3 then return tap end end
  end
  local owned = { window = true }
  local w = fakeD(at(10, 0), owned)
  Win.start(w.D)
  eq(push().on, false)
  w.cmd["desktop.game"](false)
  eq(push().on, false)
  owned.window = nil
  Win.handover()
  eq(push().on, true)
  w.D.flags.game = true
  Win.handover()
  eq(push().on, false)
  restore()
  E.leftMouseDown, E.leftMouseUp, E.leftMouseDragged = table.unpack(oldTypes, 1, 3)
  hs.spaces, hs.uielement, hs.application.watcher, hs.timer.doEvery = realSpaces, realElement, realWatcher, realEvery
end)

it("output：接管了耳机、外接屏那几句这边不说；没接管照旧", function()
  local Nw = require("plugins.natsume-desktop.watch.net")
  local realNet, realScreen, realHttp = hs.network, hs.screen, hs.http
  local screens, onScreens = { "a" }, nil
  hs.network = { reachability = { internet = function() return nil end } }
  hs.screen = { allScreens = function()
    local out = {}
    for i, id in ipairs(screens) do out[i] = { getUUID = function() return id end } end
    return out
  end, watcher = { new = function(fn) onScreens = fn; return { start = function(s) return s end } end } }
  hs.http = { asyncGet = function() end }
  local function run(owned)
    local w = fakeD(at(10, 0), owned, { net = true, devices = true })
    local output
    w.D.outProbe = { subscribe = function(fn) output = fn end }
    screens = { "a" }
    Nw.start(w.D)
    output({ headphones = false }); output({ headphones = true })
    screens = { "a", "b" }; onScreens()
    screens = { "a" }; onScreens()
    local said = {}
    for i, s in ipairs(w.said) do said[i] = s.text end
    return said
  end
  same(run({ output = true }), {})
  same(run({}), { "耳机连上了。", "接上外接屏了。", "外接屏拔了。" })
  hs.network, hs.screen, hs.http = realNet, realScreen, realHttp
end)

it("menu：接管了删掉自己的菜单栏，把同一套项交给扩展；点的那一项走原来的命令；没接管照旧", function()
  local Tr = require("plugins.natsume-desktop.watch.tray")
  local realBar, realImage, realFile = hs.menubar, hs.image, Tr.FILE
  Tr.FILE = T.tmp .. "/menu-icon.png"
  local bars = {}
  hs.menubar = { new = function()
    local bar = { deleted = false }
    function bar:setMenu(fn) self.menu = fn end
    function bar:setIcon() end
    function bar:setTitle() end
    function bar:setTooltip() end
    function bar:delete() self.deleted = true end
    bars[#bars + 1] = bar
    return bar
  end }
  hs.image = { imageFromPath = function() return nil end }
  local owned = {}
  local w = fakeD(at(10, 0), owned, {})
  local picked = {}
  w.D.menuItems = function() return { { id = "hide", name = "藏起来" }, { sep = true }, { id = "wake:off", name = "一直在听", checked = true } } end
  w.D.menuPick = function(id) picked[#picked + 1] = id end
  Tr.start(w.D)
  eq(#bars, 1)
  local remote = R.new(w.D)
  eq(remote.menu(), nil)
  remote.pick("hide")
  eq(#picked, 0, "没接管时扩展的话不算数")
  owned.menu = true
  Tr.handover()
  eq(bars[1].deleted, true)
  eq(w.emitted[#w.emitted][1], "desktop.tray")
  local menu = remote.menu()
  eq(menu.shown, true); eq(menu.tip, "夏目"); eq(menu.icon, false)
  eq(#menu.items, 3)
  eq(menu.items[1].id, "hide"); eq(menu.items[1].name, "藏起来"); eq(menu.items[1].checked, false)
  eq(menu.items[2].sep, true)
  eq(menu.items[3].checked, true)
  remote.pick("wake:off")
  same(picked, { "wake:off" })
  w.D.cfg.menubar = false
  eq(remote.menu().shown, false)
  w.D.cfg.menubar = nil
  owned.menu = nil
  Tr.handover()
  eq(#bars, 2); eq(bars[2].deleted, false)
  hs.menubar, hs.image, Tr.FILE = realBar, realImage, realFile
end)

it("这一批的设置只在接管了对应项时给（旧扩展不认多出来的键）；催睡以外的那个记号也认", function()
  local cfg = { keys = false, devices = true, wechatQuiet = false }
  local c = R.new(fakeD(at(10, 0), { sitting = true }, cfg).D).config()
  eq(c.keys, nil); eq(c.devices, nil); eq(c.wechat, nil); eq(c.wechatQuiet, nil); eq(c.wechatCall, nil)
  local d = R.new(fakeD(at(10, 0), { keys = true, output = true, wechat = true }, cfg).D).config()
  eq(d.keys, false); eq(d.devices, true); eq(d.wechat, true); eq(d.wechatQuiet, false); eq(d.wechatCall, true)
  local w = fakeD(at(10, 0))
  R.new(w.D).mark("touchBed", "2026-11-02")
  eq(w.state.touchBed, "2026-11-02")
end)

it("早上第二句：接管了（morning）这边不接着说，设置给两个开关；没接管照旧", function()
  local cfg = { overdue = false }
  eq(R.new(fakeD(at(10, 0), { unlock = true }, cfg).D).config().overdue, nil)
  local c = R.new(fakeD(at(10, 0), { morning = true }, cfg).D).config()
  eq(c.overdue, false); eq(c.days, true)
  for _, case in ipairs({ { owned = { unlock = true }, calls = 1 }, { owned = { unlock = true, morning = true }, calls = 0 } }) do
    local w = fakeD(at(8, 30), case.owned)
    local follow = 0
    w.D.holdNext = function() end
    w.D.followUpNow = function() follow = follow + 1 end
    R.new(w.D).said("greet")
    eq(follow, case.calls)
  end
end)

it("menu-own：扩展自己画角标，这边给它的头像不带点；没接管时带点照旧", function()
  local Tr = require("plugins.natsume-desktop.watch.tray")
  local store = require("core.store")
  local realBar, realImage, realCanvas, realFile = hs.menubar, hs.image, hs.canvas, Tr.FILE
  local before = store.get("zhimo.natsume.hidden")
  Tr.FILE = T.tmp .. "/menu-icon-own.png"
  local saved = {}
  local function picture(name)
    return { saveToFile = function() saved[#saved + 1] = name; return true end }
  end
  hs.menubar = { new = function() return nil end }
  hs.image = { imageFromPath = function()
    return { croppedCopy = function() return { setSize = function() return picture("plain") end } end }
  end }
  hs.canvas = { new = function()
    return setmetatable({ imageFromCanvas = function() return picture("dot") end, delete = function() end }, {})
  end }
  store.set("zhimo.natsume.hidden", true)
  for _, case in ipairs({ { owned = { menu = true }, drawn = "dot" }, { owned = { menu = true, ["menu-own"] = true }, drawn = "plain" } }) do
    saved = {}
    local w = fakeD(at(10, 0), case.owned, {})
    Tr.start(w.D)
    local menu = Tr.menu()
    eq(menu.icon, true); eq(menu.tip, "夏目 · 藏着")
    same(saved, { case.drawn })
  end
  store.set("zhimo.natsume.hidden", before)
  hs.menubar, hs.image, hs.canvas, Tr.FILE = realBar, realImage, realCanvas, realFile
end)

T.done()

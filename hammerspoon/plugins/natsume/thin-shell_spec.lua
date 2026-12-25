-- 薄壳：plugins/natsume/thin-shell.lua（身体是扩展时的 natsume 服务）。
-- 不碰真套接字：控制口的客户端换成一个记录发出的命令的假件。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok, same = T.it, T.eq, T.ok, T.same
local S = require("plugins.natsume.thin-shell")
local G = require("plugins.natsume-desktop.gate")

-- 下面有的用例换掉这几样，换之前先记着
local real = { attributes = hs.fs.attributes, appWatcher = hs.application.watcher, front = hs.application.frontmostApplication }

local function make(saved)
  local sent, events, saves = {}, {}, {}
  local settings = saved or {}
  local control = {}
  for _, kind in ipairs({ "show", "hide", "home" }) do
    control[kind] = function() sent[#sent + 1] = { type = kind }; return true end
  end
  function control.size(scale) sent[#sent + 1] = { type = "size", scale = scale }; return true end
  -- As control.lua: true when the line was handed to a connection, and then delivered(ok) is called one time.
  function control.say(text, delivered)
    sent[#sent + 1] = { type = "say", text = text }
    if delivered then delivered(true) end
    return true
  end
  function control.react(name) sent[#sent + 1] = { type = "react", name = name }; return true end
  function control.act(name, legacy) sent[#sent + 1] = { type = "act", name = name, legacy = legacy }; return true end
  function control.quiet(on, reason) sent[#sent + 1] = { type = "quiet", on = on, reason = reason }; return true end
  local svc = S.new({
    control = control, ja = { marker = "ja" }, voice = { marker = "voice" }, log = function() end,
    store = { get = function(key) return settings[key] end, set = function(key, value) settings[key] = value; saves[#saves + 1] = key end },
    emit = function(name, ...) events[#events + 1] = { name = name, args = { ... } } end,
  })
  return svc, sent, events, settings
end

T.section("动作：转给控制口")

it("say：只是一个 say 命令", function()
  local svc, sent = make()
  svc.say("到点了")
  same(sent, { { type = "say", text = "到点了" } })
end)

it("say 带的第二个参数（旧身体的停留时间）不进命令", function()
  local svc, sent = make()
  svc.say("到点了", { hold = 5000 })
  same(sent, { { type = "say", text = "到点了" } })
end)

it("react success 带台词：先发做什么（旧扩展用笑脸），再 say", function()
  local svc, sent = make()
  svc.react("success", "打开了。")
  same(sent, { { type = "act", name = "success", legacy = "smile" }, { type = "say", text = "打开了。" } })
end)

it("react failure：做没办成的反应，旧扩展出 sad", function()
  local svc, sent = make()
  svc.react("failure", "没成。")
  same(sent[1], { type = "act", name = "failure", legacy = "sad" })
end)

it("react 带 feedback：按反馈名做，不按种类；催睡是 idle 加看时间", function()
  local svc, sent = make()
  svc.react("success", nil, { feedback = "wave" })
  svc.react("idle", nil, { feedback = "watch" })
  svc.react("success", nil, { feedback = "watch" })
  svc.react("coffee", nil, { feedback = "tray" })
  same(sent, {
    { type = "act", name = "greet", legacy = "smile" }, { type = "act", name = "bedtime" },
    { type = "act", name = "schedule", legacy = "smile" }, { type = "act", name = "meal" },
  })
end)

it("feedback、face、gesture、语音一轮：对到做一个动作的名字上", function()
  local svc, sent = make()
  eq(svc.feedback("copied"), true)
  eq(svc.face("laughing"), true)
  eq(svc.face("sad"), true)
  eq(svc.gesture("点头"), true)
  svc.turn("listen_start")
  svc.turn("confirm_needed")
  svc.turn("task_ok")
  same(sent, {
    { type = "act", name = "copied" }, { type = "act", name = "face.smile" }, { type = "act", name = "face.sad", legacy = "sad" },
    { type = "act", name = "action.nod" }, { type = "act", name = "listen" }, { type = "act", name = "waiting" },
  })
  eq(svc.feedback("没有这个"), false)
  eq(svc.face(nil), false)
  eq(svc.gesture(nil), false)
  eq(#sent, 6, "不认识的什么也不发")
end)

it("react 的种类不认识：只出台词；没有台词也没有表情就什么都不发", function()
  local svc, sent = make()
  svc.react("idle", "嗯。")
  same(sent, { { type = "say", text = "嗯。" } })
  local svc2, sent2 = make()
  svc2.react("idle")
  eq(#sent2, 0)
end)

it("speakOnly 没有声音：只出气泡", function()
  local svc, sent = make()
  svc.speakOnly("嗯")
  same(sent, { { type = "say", text = "嗯" } })
end)

it("show / hide / home / quiet", function()
  local svc, sent = make()
  svc.show(); svc.hide(); svc.home(); svc.quiet(true, "meeting")
  same(sent, { { type = "show" }, { type = "hide" }, { type = "home" }, { type = "quiet", on = true, reason = "meeting" } })
end)

it("大小：setScale 直接给，resize 一步 0.25", function()
  local svc, sent = make()
  svc.setScale(1.5)
  svc.resize(1)
  svc.resize(-1)
  svc.resize(-1)
  same(sent, {
    { type = "size", scale = 1.5 }, { type = "size", scale = 1.75 }, { type = "size", scale = 1.5 }, { type = "size", scale = 1.25 },
  })
  eq(svc.scale(), 1.25)
  eq(svc.setScale("大"), false, "不是数就不发")
  eq(#sent, 4)
end)

T.section("旧身体才有的动作：什么也不发")

it("走、坐、姿势、语音一轮这些调了不报错，也不发命令", function()
  local svc, sent = make()
  for _, name in ipairs({ "feedback", "hush", "face", "setFacing", "clearBubble", "hold", "fade", "watchHover", "setWeather",
    "setBadge", "walk", "settle", "setHome", "windowMoved", "standOn", "gesture" }) do   -- "x" 是谁都不认识的名字
    svc[name]("x", "y", "z")
  end
  eq(#sent, 0)
end)

it("claimClick 给回一个能调的撤销函数", function()
  local svc = make()
  svc.claimClick(8, function() end)()
end)

T.section("问题：她安静站着，没人拿着她")

it("监视器会拿来判断的几个问题都是「没有」，所以他们照常说话", function()
  local svc = make()
  for _, name in ipairs({ "lifted", "sitting", "busy", "away", "skipWhileEdge", "edgeHidden" }) do
    eq(svc[name](), false, name)
  end
  eq(svc.visible(), true)
  eq(svc.stayDesktop(), false)
  eq(svc.webview():isVisible(), true)
  eq(svc.webview():frame(), nil)
end)

it("ground 不是 dock、window、air：爬窗口的监视器不起", function()
  local svc = make()
  local kind = svc.ground().kind
  ok(kind ~= "dock" and kind ~= "window" and kind ~= "air", kind)
end)

it("visible 跟着 show / hide", function()
  local svc = make()
  svc.hide()
  eq(svc.visible(), false)
  svc.show()
  eq(svc.visible(), true)
end)

it("where 给能做算术的数，没有屏幕也一样", function()
  local svc = make()
  local where = svc.where()
  eq(type(where.x), "number")
  eq(type(where.w), "number")
  eq(type(where.frame.y), "number")
end)

it("ja、voice、config 是别的插件直接读的字段", function()
  local svc = make()
  eq(svc.ja.marker, "ja")
  eq(svc.voice.marker, "voice")
  eq(type(svc.config.scale.default), "number")
  eq(svc.mode(), "desktop")
  svc.setMode("top")
  eq(svc.mode(), "top")
  svc.setMuted(true)
  eq(svc.muted(), true)
  same(svc.gestures(), {})
  eq(svc.renderStatus(), "extension")
end)

T.section("她还在的假象：监视器和提醒照常走")

it("walking 是字段（旧身体里就是），不是函数：不会让「她在走」的判断变成真", function()
  local svc = make()
  eq(svc.walking, false)
end)

it("calm 是真：她没在说话、没被拿着，音乐、天气这些监视器可以开口", function()
  local svc = make()
  eq(svc.calm(), true)
end)

it("webview 的替身：看得见、没有窗口框；提醒到点因此走「直接说」，不发系统通知", function()
  local svc = make()
  local view = svc.webview()
  eq(view:isVisible(), true)
  eq(view:frame(), nil)
  svc.hide()
  eq(view:isVisible(), false)
  view:show(); view:level(1); view:orderAbove(nil)
end)

it("windows 是空表：站窗口的监视器没有东西可读，也不报错", function()
  local svc = make()
  same(svc.windows(), {})
  eq(svc.winById(1, 2), nil)
  eq(svc.windowOK(nil), nil)
end)

it("专注姿势不认（study 不存在）：专注监视器退回只出气泡；递茶回「没递成」", function()
  local svc = make()
  eq(svc.study, nil)
  local started, why = svc.tea(true, {})
  eq(started, false)
  eq(why, "extension")
end)

it("speakOnly：气泡送到后没有声音时，告诉等着听开头的人时长是 0", function()
  local svc, sent = make()
  local secs
  svc.speakOnly("嗯？", function(n) secs = n end)
  eq(secs, 0)
  same(sent, { { type = "say", text = "嗯？" } })
end)

it("react 和 turn 照旧发总线事件，听着的插件（语音一轮收尾、选项卡、站窗口）才有反应", function()
  local svc, _, events = make()
  svc.react("success", "好了。")
  svc.turn("listen_start", { a = 1 })
  eq(events[1].name, "natsume.react")
  same(events[1].args, { "success", "好了。" })
  eq(events[2].name, "natsume.turn")
  eq(events[2].args[1], "listen_start")
end)

T.section("记住用户选过的")

it("藏起来、静音、模式写进旧身体用的同名本机设置：切回去时还在", function()
  local svc, _, _, settings = make()
  svc.hide()
  eq(settings["zhimo.natsume.hidden"], true)
  svc.show()
  eq(settings["zhimo.natsume.hidden"], false)
  svc.setMuted(true)
  eq(settings["zhimo.natsume.muted"], true)
  svc.setMode("top")
  eq(settings["zhimo.natsume.mode"], "top")
  svc.setScale(1.5)
  eq(settings["zhimo.natsume.extensionScale"], 1.5)
  eq(settings["zhimo.natsume.scale"], nil, "旧身体的大小键不动：单位不同")
end)

it("重载后读回来：藏着就是藏着，visible 为假，监视器不说话", function()
  local svc = make({ ["zhimo.natsume.hidden"] = true, ["zhimo.natsume.extensionScale"] = 1.5, ["zhimo.natsume.muted"] = true, ["zhimo.natsume.mode"] = "top" })
  eq(svc.visible(), false)
  eq(svc.scale(), 1.5)
  eq(svc.muted(), true)
  eq(svc.mode(), "top")
end)

it("sync 把藏着和大小告诉扩展（它没在跑就丢掉）", function()
  local svc, sent = make({ ["zhimo.natsume.hidden"] = true, ["zhimo.natsume.extensionScale"] = 1.5 })
  svc.sync()
  same(sent, { { type = "hide" }, { type = "size", scale = 1.5 } })
  local fresh, none = make()
  fresh.sync()
  eq(#none, 0)
end)

it("resize 不超出 0.5 到 2", function()
  local svc, sent = make({ ["zhimo.natsume.extensionScale"] = 2 })
  svc.resize(1)
  eq(sent[1].scale, 2)
  local small, sent2 = make({ ["zhimo.natsume.extensionScale"] = 0.5 })
  small.resize(-1)
  eq(sent2[1].scale, 0.5)
end)

T.section("启动器的命令")

it("hide / show / bigger / smaller / reset", function()
  local svc, sent = make()
  svc.command("hide"); svc.command("show"); svc.command("bigger"); svc.command("smaller"); svc.command("reset")
  local types = {}
  for _, c in ipairs(sent) do types[#types + 1] = c.type .. (c.scale and string.format("=%g", c.scale) or "") end
  eq(table.concat(types, " "), "hide show show size=1.25 show size=1 show size=1")
end)

it("settings 开设置面板，quit 让启动器显示退出那一条", function()
  local svc = make()
  local opened, shown
  local ctx = { use = function(name)
    if name == "panel" then return { open = function() opened = true end } end
    if name == "launcher" then return { show = function(o) shown = o.query end } end
  end }
  svc.command("settings", ctx)
  svc.command("quit", ctx)
  ok(opened)
  eq(shown, "退出 Hammerspoon")
end)

it("quit 没有启动器（让给 Raycast 了）：说一句做不到，不静默", function()
  local svc, sent = make()
  local ctx = { use = function() return nil end }
  svc.command("quit", ctx)
  eq(#sent, 2, "a reaction and a line")
  eq(sent[1].type, "act"); eq(sent[1].name, "failure"); eq(sent[2].type, "say")
  ok(sent[2].text:find("启动器关着", 1, true), sent[2].text)
end)

it("别的命令（聊天、动作）调了不报错、不发东西", function()
  local svc, sent = make()
  svc.command("chat"); svc.command("gesture:wave"); svc.command("editVocab"); svc.command(nil)
  eq(#sent, 0)
end)

T.section("接到总线上")

it("launcher.done 出 smile 和台词，launcher.fail 出 sad 和台词，natsume.command 走 command", function()
  local handlers, sockets, sent, timers, dropped = {}, {}, {}, {}, {}
  local ctx = {
    on = function(event, fn) handlers[event] = fn end,
    emit = function() end,
    after = function(_, fn)
      local timer = { stopped = false, fn = fn }
      function timer:stop() timer.stopped = true end
      timers[#timers + 1] = timer
      return timer
    end,
    drop = function(timer) dropped[#dropped + 1] = timer end,
    keep = function(o) return o end,
    use = function() return nil end,
  }
  hs.fs.attributes = function() return "socket" end
  hs.socket = { new = function(callback)
    local s = { callback = callback }
    function s:connect(_, done) s.done = done end
    function s:write(data) sent[#sent + 1] = (data:gsub("\n$", "")) end
    function s:read() end
    function s:disconnect() end
    sockets[#sockets + 1] = s
    return s
  end }
  local svc = S.start(ctx, { path = function() return "/tmp/natsume.sock" end, ja = {}, voice = {}, log = function() end })
  handlers["launcher.done"]("打开了。")
  handlers["launcher.fail"]("没成。")
  handlers["natsume.command"]("hide")
  for _, s in ipairs(sockets) do s.done(); s.callback('{"v":1,"ok":true}\n') end
  same(sent, {
    '{"v":1,"type":"act","name":"success"}', '{"v":1,"type":"say","text":"打开了。"}',
    '{"v":1,"type":"act","name":"failure"}', '{"v":1,"type":"say","text":"没成。"}',
    '{"v":1,"type":"hide"}',
  })
  eq(svc.owner, "extension")
  eq(#dropped, 5, "每个答完的连接放掉自己的计时器，不在插件里留着")
  eq(#timers, 5)
  svc.stop()
end)

T.section("安静时段：真的监视器、真的总线、真的控制口客户端")

local SOCK = "/tmp/natsume-thin-shell-spec.sock"
local OSU, FINDER = "sh.ppy.osu.lazer", "com.apple.finder"

-- 假的只有套接字、套接字文件、前台应用和时钟。连上、写、答复都是当场的。
-- opts.present = false：扩展没在跑。opts.front：起来时前台的应用。
local function wired(opts)
  opts = opts or {}
  local bus = require("core.bus").new()
  local w = { present = opts.present ~= false, listening = true, ino = 1, front = opts.front or FINDER, lines = {}, timers = {}, kept = {} }

  hs.fs.attributes = function(path, what)
    if path ~= SOCK then return real.attributes(path, what) end
    if not w.present then return nil end
    if what == "mode" then return "socket" end
    return { ino = w.ino, change = 0, modification = 0 }
  end
  hs.socket = { new = function(callback)
    local s = {}
    function s:connect(_, done) if w.listening then done() end end
    function s:write(data)
      local line = data:gsub("\n$", "")
      -- 订阅那条连接另记：它只答一次，之后等事件
      if line:find('"subscribe"', 1, true) then s.listens, w.listener = true, callback
      elseif line == '{"v":1,"type":"moved"}' then w.askedMoved = (w.askedMoved or 0) + 1   -- 只是问扩展接管了什么，不改它的状态
      else w.lines[#w.lines + 1] = line end
    end
    function s:read() if not (s.listens and s.acked) then s.acked = true; callback('{"v":1,"ok":true}\n') end end
    function s:connected() return true end
    function s:disconnect() end
    return s
  end }
  hs.application.frontmostApplication = function() return { bundleID = function() return w.front end } end
  hs.application.watcher = { activated = 5, terminated = 2, new = function(fn)
    w.appEvent = fn
    return { start = function(self) return self end, stop = function() end }
  end }

  local function after(_, fn)
    local timer = { fn = fn, stopped = false }
    function timer:stop() self.stopped = true end
    w.timers[#w.timers + 1] = timer
    return timer
  end
  local function context(name, extra)
    local ctx = { after = after, drop = function() end, keep = function(o) w.kept[#w.kept + 1] = o; return o end,
      on = function(ev, fn) return bus.on(ev, fn, name) end, emit = function(ev, ...) return bus.emit(ev, ...) end }
    ctx.use = extra or function() return nil end
    return ctx
  end

  -- natsume-desktop 这一头：真的 watch/game.lua、watch/focus.lua、gate.switches
  local F = { focus = false, game = false }
  local Fo = require("plugins.natsume-desktop.watch.focus")
  Fo.dir = T.tmp .. "/focus-state"
  Fo.file = Fo.dir .. "/focus"
  os.remove(Fo.file)

  -- 和真的启动顺序一样：natsume 在 natsume-desktop 前面（plugins.json）
  -- opts.desktopLate：natsume-desktop 还没起完，它的服务这时还拿不到
  w.desktopReady = not opts.desktopLate
  w.svc = S.start(context("natsume", function(name)
    if name == "desktop" and w.desktopReady then return { switches = function() return G.switches(F) end } end
  end), { path = function() return SOCK end, ja = {}, voice = {}, log = function() end })

  local D = { ctx = context("natsume-desktop"), flags = F, cfg = {}, G = G, w = {}, log = function() end,
    now = os.time, category = function() return nil end, emit = function() end, on = function() end }
  require("plugins.natsume-desktop.watch.game").start(D)
  Fo.start(D)

  w.F, w.bus = F, bus
  function w.activate(bid) w.front = bid; w.appEvent(nil, 5) end
  function w.dnd(on)
    T.write(Fo.file, on and "on\n" or "off\n")
    for _, watcher in ipairs(T.fake.watchers) do watcher.fn({ Fo.file }) end
  end
  -- 定时看一眼扩展在不在的那个计时器走一下
  function w.poll()
    for _, o in ipairs(w.kept) do if o.every then o.fn() end end
  end
  -- 让连接的超时计时器到点
  function w.expire()
    local list = w.timers
    w.timers = {}
    for _, timer in ipairs(list) do if not timer.stopped then timer.fn() end end
  end
  function w.take()
    local out = w.lines
    w.lines = {}
    return out
  end
  return w
end

local function quiet(on, reason) return '{"v":1,"type":"quiet","on":' .. tostring(on) .. ',"reason":"' .. reason .. '"}' end
local HIDE, SHOW = '{"v":1,"type":"hide"}', '{"v":1,"type":"show"}'

it("游戏到前台发 quiet game，切出去解除；她还看得见", function()
  local w = wired()
  w.activate(OSU)
  same(w.take(), { quiet(true, "game") })
  eq(w.svc.visible(), true, "游戏时留在屏上")
  w.activate(FINDER)
  same(w.take(), { quiet(false, "game") })
end)

it("起来时游戏就在前台：也告诉扩展", function()
  local w = wired({ front = OSU })
  same(w.take(), { quiet(true, "game") })
end)

it("勿扰一开马上发 quiet dnd（不等 10 秒一跳），关掉解除", function()
  local w = wired()
  w.dnd(true)
  same(w.take(), { quiet(true, "dnd") })
  eq(w.svc.visible(), false)
  eq(w.svc.webview():isVisible(), false)
  w.dnd(false)
  same(w.take(), { quiet(false, "dnd") })
  eq(w.svc.visible(), true)
end)

it("微信在前台、专注、安静的应用（desktop.quiet）什么都不发", function()
  local w = wired()
  w.F.wechat, w.F.studying, w.F.appQuiet = true, true, true
  w.bus.emit("desktop.quiet", true)
  same(w.take(), {})
  eq(w.svc.visible(), true)
  w.poll()
  same(w.take(), { quiet(false, "dnd"), quiet(false, "game") }, "对状态时它们也不算")
end)

it("勿扰、开会（hide / show）、游戏叠着：各管各的，最后一种解除才看得见", function()
  local w = wired()
  w.dnd(true)
  w.svc.hide()            -- watch/meeting.lua 进会
  w.activate(OSU)
  w.activate(FINDER)
  eq(w.svc.visible(), false)
  w.dnd(false)
  eq(w.svc.visible(), false, "会还开着")
  w.svc.show()            -- 会开完
  eq(w.svc.visible(), true)
  same(w.take(), { quiet(true, "dnd"), HIDE, quiet(true, "game"), quiet(false, "game"), quiet(false, "dnd"), SHOW })
end)

it("用户自己藏起的：勿扰、游戏解除后不发 show，对状态时重发 hide", function()
  local w = wired()
  w.svc.hide()
  w.dnd(true); w.activate(OSU); w.activate(FINDER); w.dnd(false)
  same(w.take(), { HIDE, quiet(true, "dnd"), quiet(true, "game"), quiet(false, "game"), quiet(false, "dnd") })
  eq(w.svc.visible(), false)
  w.poll()
  same(w.take(), { HIDE, quiet(false, "dnd"), quiet(false, "game") })
end)

it("Hammerspoon 重载后：第一次看到扩展就把每个开关的现状发一遍（扩展可能还记着旧的），之后不重复", function()
  local w = wired()
  same(w.take(), {})
  w.poll()
  same(w.take(), { quiet(false, "dnd"), quiet(false, "game") })
  w.poll(); w.poll()
  same(w.take(), {})
end)

it("勿扰开着时重载、桌面互动还没起完就看到了扩展：不发解除，起完以后只发现状", function()
  local w = wired({ desktopLate = true })
  w.poll()                -- 这时 watch/focus.lua 读到了也好、没读到也好，开关都还拿不到
  w.poll()
  same(w.take(), {}, "没读到不当成关")
  w.dnd(true)
  w.desktopReady = true
  w.poll()
  same(w.take(), { quiet(true, "dnd"), quiet(true, "dnd"), quiet(false, "game") })
  w.poll()
  same(w.take(), {})
end)

it("桌面互动一直没有（这个插件关了）：等够几次以后当成关，不把她一直藏着", function()
  local w = wired({ desktopLate = true })
  for _ = 1, S.WAIT_TICKS do w.poll() end
  same(w.take(), {})
  w.poll()
  same(w.take(), { quiet(false, "dnd"), quiet(false, "game") })
  w.poll()
  same(w.take(), {})
end)

it("扩展晚启动：之前丢掉的状态补上", function()
  local w = wired({ present = false })
  w.dnd(true)
  w.svc.hide()
  w.poll()
  same(w.take(), {})
  w.present = true
  w.poll()
  same(w.take(), { HIDE, quiet(true, "dnd"), quiet(false, "game") })
end)

it("扩展重启（套接字换了一个新的）：再发一遍", function()
  local w = wired()
  w.activate(OSU)
  w.poll()
  w.take()
  w.ino = 2
  w.poll()
  same(w.take(), { quiet(false, "dnd"), quiet(true, "game") })
end)

it("扩展离线时不报看得见：套接字文件不在，或在但没人接；回来后对状态", function()
  local w = wired()
  eq(w.svc.visible(), true)
  w.present = false
  eq(w.svc.visible(), false)
  eq(w.svc.webview():isVisible(), false)
  w.present = true
  w.poll()
  w.take()
  w.listening = false
  w.poll()
  w.expire()
  eq(w.svc.visible(), false, "没人接")
  w.listening = true
  w.poll()
  eq(w.svc.visible(), true)
  same(w.take(), { quiet(false, "dnd"), quiet(false, "game") })
  hs.fs.attributes, hs.application.watcher, hs.application.frontmostApplication = real.attributes, real.appWatcher, real.front
end)

T.section("声音：气泡送到了才念，安静规则照旧身体")

-- 控制口、日语对照、声音都是假的。opts.deliver = false：扩展没收下；opts.sent = false：连发都没发出去；
-- opts.hold：送达回调先不调，攒在 w.pending。
local function voiced(opts)
  opts = opts or {}
  local w = { bubbles = {}, spoken = {}, notes = {}, stops = 0, pending = {}, clock = 100, switches = { dnd = false, game = false } }
  local control = {}
  w.reacts, w.mouth = {}, {}
  for _, kind in ipairs({ "show", "hide", "home", "size", "quiet", "unlisten" }) do control[kind] = function() return true end end
  function control.react(name) w.reacts[#w.reacts + 1] = name; return true end
  function control.act(name) w.reacts[#w.reacts + 1] = name; return true end
  function control.speak(ms) w.mouth[#w.mouth + 1] = ms; return not opts.speakFails end
  function control.probe(done) done(true) end
  function control.identity() return "a" end
  function control.listen(onEvent) w.event = onEvent end
  function control.say(text, delivered)
    w.bubbles[#w.bubbles + 1] = text
    if opts.sent == false then return false end
    local function answer() delivered(opts.deliver ~= false) end
    if opts.hold then w.pending[#w.pending + 1] = answer else answer() end
    return true
  end
  local saved = opts.saved or {}
  w.voice = {
    say = function(text, onStart) w.spoken[#w.spoken + 1] = text; if onStart then onStart(opts.seconds or 1.5) end end,
    stop = function() w.stops = w.stops + 1; if w.voice.onStop then w.voice.onStop() end end,
    note = function(text) w.notes[#w.notes + 1] = text end,
  }
  w.svc = S.new({
    control = control,
    touchLine = opts.touchLine,
    ja = { say = function(text) if text ~= "没有对应。" then return "ja:" .. text end end },
    voice = w.voice,
    store = { get = function(k) return saved[k] end, set = function(k, v) saved[k] = v end },
    switches = function() return w.switches end,
    listening = function() return w.listening end,
    meeting = function() return w.meeting end,
    now = function() return w.clock end,
    log = function() end,
  })
  return w
end

it("say、带文字的 react、speakOnly：照旧发气泡，同时念日语", function()
  local w = voiced()
  w.svc.say("到点了")
  w.svc.react("success", "打开 Safari 了。")
  local secs = {}
  w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
  same(w.bubbles, { "到点了", "打开 Safari 了。", "嗯？" })
  same(w.spoken, { "ja:到点了", "ja:打开 Safari 了。", "ja:嗯？" })
  same(secs, { 1.5 }, "onStart 按声音的真实时长回，只一次")
end)

for _, case in ipairs({
  { "静音", function(w) w.svc.setMuted(true) end },
  { "她被藏起来", function(w) w.svc.hide() end },
  { "勿扰（桌面插件的开关）", function(w) w.switches.dnd = true end },
  { "勿扰（事件已经转过来）", function(w) w.switches = nil; w.svc.quiet(true, "dnd") end },
  { "游戏", function(w) w.switches.game = true end },
  { "开会（开会时藏起来关掉了也一样）", function(w) w.meeting = true end },
}) do
  it("不出声，气泡照发：" .. case[1], function()
    local w = voiced()
    case[2](w)
    w.svc.react("success", "打开 Safari 了。")
    local secs = {}
    w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
    eq(#w.bubbles, 2)
    eq(#w.spoken, 0)
    same(secs, { 0 }, "没有声音就当作没有时长")
  end)
end

it("按住说话：say 和 react 不出声；speakOnly（叫名字的应答）照旧身体照念", function()
  local w = voiced()
  w.listening = true
  w.svc.say("到点了")
  w.svc.react("success", "好了。")
  eq(#w.spoken, 0)
  w.svc.speakOnly("嗯？")
  same(w.spoken, { "ja:嗯？" })
end)

it("打开静音当场停掉正在念的；stop 也停", function()
  local w = voiced()
  w.svc.setMuted(true)
  eq(w.stops, 1)
  w.svc.setMuted(false)
  eq(w.stops, 1)
end)

for _, case in ipairs({ { "扩展没收下", { deliver = false } }, { "扩展没在跑", { sent = false } } }) do
  it("气泡发不出去就不出声：" .. case[1], function()
    local w = voiced(case[2])
    w.svc.say("到点了")
    local secs = {}
    w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
    eq(#w.spoken, 0)
    same(secs, { 0 })
  end)
end

it("送达以后才念，按送达那一刻的安静规则", function()
  local w = voiced({ hold = true })
  w.svc.say("到点了")
  eq(#w.spoken, 0)
  w.switches.game = true
  w.pending[1]()
  eq(#w.spoken, 0)
end)

it("hush：下一次这句只出气泡；过了 15 秒失效", function()
  local w = voiced()
  w.svc.hush("歇一下。")
  w.svc.say("歇一下。")
  eq(#w.spoken, 0, "桌面监视器主动说的话默认不念")
  w.svc.say("歇一下。")
  eq(#w.spoken, 1, "记号只管一次")
  w.svc.hush("歇一下。")
  w.clock = w.clock + 16
  w.svc.say("歇一下。")
  eq(#w.spoken, 2)
end)

it("开会那两句自己的话（announce）照旧念；别的安静规则仍然管", function()
  local w = voiced()
  w.meeting = true
  w.svc.announce("开会了。")
  w.svc.say("开会了。")
  same(w.spoken, { "ja:开会了。" })
  w.switches.dnd = true
  w.svc.announce("开会了。")
  w.svc.say("开会了。")
  eq(#w.spoken, 1)
end)

it("没有日语的句子：不念，记进 voice.log", function()
  local w = voiced()
  w.svc.say("没有对应。")
  eq(#w.spoken, 0)
  eq(#w.notes, 1)
end)

it("桌面互动的出口：开会那条 announce，主动的话 hush", function()
  local Say = require("plugins.natsume-desktop.say")
  local calls = {}
  local N = { hush = function() calls[#calls + 1] = "hush" end, announce = function() calls[#calls + 1] = "announce" end,
    say = function() calls[#calls + 1] = "say" end, react = function() calls[#calls + 1] = "react" end }
  Say.out(N, "meeting", nil, "开会了。", false)
  same(calls, { "hush", "announce", "say" })
end)

T.section("嘴：念多久动多久（PRO-1144）")

it("开始出声时按声音的秒数发 speak；中途静音、stopVoice 时发 0", function()
  local w = voiced({ seconds = 2.5 })
  w.svc.say("到点了")
  same(w.mouth, { 2500 })
  w.clock = w.clock + 1
  w.svc.setMuted(true)
  same(w.mouth, { 2500, 0 })
  w.svc.stopVoice()
  same(w.mouth, { 2500, 0 }, "已经停了就不再发")
end)

it("念完以后的停、没出声的句子：不发停", function()
  local w = voiced({ seconds = 2 })
  w.svc.say("到点了")
  w.clock = w.clock + 2
  w.svc.stopVoice()
  same(w.mouth, { 2000 })
  local silent = voiced({ seconds = 0 })
  silent.svc.say("到点了")
  silent.svc.stopVoice()
  same(silent.mouth, {})
end)

it("不出声时不动嘴", function()
  local w = voiced({ deliver = false })
  w.svc.say("到点了")
  same(w.mouth, {})
end)

T.section("扩展的事件：摸头、掉下来（PRO-1144）")

it("摸头：桌面互动挑的句子出气泡、念同一句；脸扩展已经挑了，不再发", function()
  local asked
  local w = voiced({ touchLine = function(lines) asked = lines; return "……你很闲？" end })
  w.svc.tick()
  w.event("touch")
  same(asked, S.TOUCH_LINES)
  same(w.bubbles, { "……你很闲？" })
  same(w.spoken, { "ja:……你很闲？" })
  same(w.reacts, {})
end)

for _, case in ipairs({ { "没有桌面互动", nil }, { "桌面互动出错", function() error("坏了") end } }) do
  it("摸头：" .. case[1] .. "就从旧身体那几句里挑", function()
    local w = voiced({ touchLine = case[2] })
    w.svc.tick()
    w.event("touch")
    local found = false
    for _, line in ipairs(S.TOUCH_LINES) do found = found or line == w.bubbles[1] end
    ok(found, tostring(w.bubbles[1]))
    eq(#w.spoken, 1)
  end)
end

it("窗口关了、被甩下来：气泡和声音；静音时只有气泡", function()
  local w = voiced()
  w.svc.tick()
  w.event("fell")
  w.event("shake")
  same(w.bubbles, { S.FELL_LINE, S.SHAKE_LINE })
  same(w.spoken, { "ja:" .. S.FELL_LINE, "ja:" .. S.SHAKE_LINE })
  same(w.reacts, {})
  w.svc.setMuted(true)
  w.event("fell")
  eq(#w.bubbles, 3)
  eq(#w.spoken, 2)
end)

it("摸头换着来和掉下来的每一句都有日语", function()
  local ja = require("plugins.natsume.ja")
  local L = require("plugins.natsume-desktop.lines")
  local all = { S.FELL_LINE, S.SHAKE_LINE, "……再摸收费。", "……你很闲？", "……还不睡？", "……吃了没？", "……站起来了没？", "……刚起，别闹。", "……笨蛋。" }
  for _, line in ipairs(S.TOUCH_LINES) do all[#all + 1] = line end
  for _, line in ipairs(L.HER_DAY) do all[#all + 1] = line end
  for _, line in ipairs(all) do ok(ja.say(line), "没有日语：" .. line) end
end)

it("speak 发不出去：声音照念，不报错", function()
  local w = voiced({ speakFails = true })
  w.svc.say("到点了")
  local secs = {}
  w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
  same(w.spoken, { "ja:到点了", "ja:嗯？" })
  same(secs, { 1.5 })
end)

T.section("声音归扩展（PRO-1244）：按扩展的回报走")

-- moved：扩展对 `moved` 的回答。控制口、对照表、声音都是假的。
local function handed(moved, opts)
  opts = opts or {}
  local w = { sent = {}, spoken = {}, notes = {}, clock = 100, switches = { dnd = false, game = false }, timers = {}, stops = 0 }
  local function record(kind, value) w.sent[#w.sent + 1] = { kind, value } end
  local control = {}
  w.control = control
  for _, kind in ipairs({ "show", "hide", "home", "size", "unlisten", "react", "act", "speak" }) do
    control[kind] = function() return true end
  end
  function control.quiet(on, reason) record("quiet", tostring(reason) .. (on and " on" or " off")); return true end
  function control.probe(done) done(opts.up == nil or opts.up()) end
  function control.identity() return opts.identity and opts.identity() or "a" end
  if opts.online then function control.online() return opts.online() end end
  function control.listen(onEvent) w.event = onEvent end
  function control.listening() return opts.listening ~= false end
  -- 和真控制口一样，每次回话给一张新表：薄壳收回归属时会就地清它手里的那张
  function control.moved(done)
    if opts.noAnswer then return end
    local set = {}
    for item, on in pairs(opts.moved and opts.moved() or moved) do set[item] = on end
    done(set)
  end
  -- 状态观察的那几句（PRO-1251）
  function control.encodeDesk(flags) return tostring(flags.meeting) end
  function control.desk(flags) record("desk", tostring(flags.meeting)); return true end
  function control.encodeConfig(config) return tostring(config.greet) end
  function control.deskConfig(config) record("deskConfig", config.greet); return true end
  function control.deskSpent(kind) record("spent", kind); return true end
  function control.deskEvent(name) record("deskEvent", name); return true end
  function control.deskFacts(id, facts) record("facts", { id = id, facts = facts }); return true end
  function control.say(text, delivered) record("say", text); if delivered then delivered(true) end; return true end
  function control.encodeMenu(menu) return menu.tip end
  function control.deskMenu(menu) record("menu", menu.tip); return true end
  function control.line(id, text, japanese, delivered)
    record("line", { id = id, text = text, japanese = japanese })
    delivered(opts.refuse == nil, opts.refuse)
    return true
  end
  function control.voiceStop() record("stop") return true end
  function control.voiceHold(ms) record("hold", ms) return true end
  function control.voiceConfig(c) record("config", c) return true end
  function control.voiceGate(g) record("gate", g) return true end
  function control.appHold() record("appHold") return true end
  -- 选项卡、提醒、日历（PRO-1329）
  function control.choices(id, items, ttlMs) record("choices", { id = id, n = #items, ttlMs = ttlMs }); return true end
  function control.choicesClose(id) record("choicesClose", id); return true end
  function control.deskReminded(entries) record("reminded", #entries); return true end
  w.svc = S.new({
    ledger = opts.ledger,
    notify = opts.notify,
    control = control,
    ja = {
      say = function(text) return "ja:" .. text end,
      all = function(text) return text == "没有对应。" and {} or { "ja:" .. text } end,
      takeOnce = function(text) return text == "今天有雨。" and "今日は雨。" or nil end,
    },
    voice = {
      say = function(text) w.spoken[#w.spoken + 1] = text end,
      stop = function() w.stops = w.stops + 1 end,
      speaking = function() return false end,
      holdFor = function() end,
      note = function(text) w.notes[#w.notes + 1] = text end,
      config = { engine = "fish", vary = true, fish = { timeout = 8 }, sovits = { root = "/home/user/natsume" } },
    },
    store = { get = function() return nil end, set = function() end },
    switches = function() return w.switches end,
    listening = function() return w.listening == true end,
    meeting = function() return w.meeting == true end,
    emit = function(name) record("emit", name) end,
    desk = opts.desk and function() return opts.desk end,
    now = function() return w.clock end,
    after = function(seconds, fn) local t = { seconds = seconds, fn = fn, stop = function(self) self.stopped = true end }; w.timers[#w.timers + 1] = t; return t end,
    log = function() end,
  })
  function w.kinds(kind)
    local out = {}
    for _, item in ipairs(w.sent) do if item[1] == kind then out[#out + 1] = item[2] or true end end
    return out
  end
  w.svc.tick()
  return w
end

it("接管了 voice：该念时发 line、自己不出声；开始出声才回秒数，只一次", function()
  local w = handed({ voice = true })
  local secs = {}
  w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
  same(w.kinds("line"), { { id = 1, text = "嗯？" } })
  same(w.kinds("say"), {})
  same(w.spoken, {}, "声音归扩展，这里不念")
  same(secs, {})
  w.event("speaking", 1, 2500)
  w.event("spoke", 1)
  w.event("silent", 1)
  same(secs, { 2.5 })
  eq(#w.timers, 1); eq(w.timers[1].stopped, true)
end)

it("接管了 voice：不该念时发 say；没有日语的记一笔、发 say；拼出来的句子带着日语发", function()
  local w = handed({ voice = true })
  w.svc.say("没有对应。")
  same(w.notes, { "没有日语：没有对应。" })
  w.switches.dnd = true
  w.svc.say("到点了")
  w.switches.dnd = false
  w.svc.hush("自言自语。")
  w.svc.say("自言自语。")
  w.svc.say("今天有雨。")
  same(w.kinds("say"), { "没有对应。", "到点了", "自言自语。" })
  same(w.kinds("line"), { { id = 1, text = "今天有雨。", japanese = "今日は雨。" } })
end)

it("没接管（扩展旧、或回报里没有 voice）：和以前一样自己念", function()
  local w = handed({})
  w.svc.say("到点了")
  same(w.kinds("line"), {})
  same(w.spoken, { "ja:到点了" })
  eq(w.svc.takes("app-open"), false)
end)

it("扩展没收下、没订阅上、超时：onStart(0)，不出声也不报错", function()
  for _, opts in ipairs({ { refuse = "hidden" }, { listening = false } }) do
    local w = handed({ voice = true }, opts)
    local secs = {}
    w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
    same(secs, { 0 })
    same(w.spoken, {})
  end
  local w = handed({ voice = true })
  local secs = {}
  w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
  w.timers[1].fn()
  w.event("speaking", 1, 1000)
  same(secs, { 0 })
end)

it("扩展断开：等着的句子回 0，回报照旧算数，自己不出声", function()
  local up = true
  local w = handed({ voice = true }, { up = function() return up end })
  local secs = {}
  w.svc.speakOnly("嗯？", function(s) secs[#secs + 1] = s end)
  up = false
  w.svc.tick()
  same(secs, { 0 })
  eq(w.svc.takes("voice"), true)
end)

it("stop、holdFor、speaking 转给扩展，事件带回来开始和结束", function()
  local w = handed({ voice = true })
  w.event("speaking", 0, 2000)
  eq(w.svc.voice.speaking(0), true, "扩展自己那句（打开应用）也算在说话")
  w.clock = w.clock + 2.5
  eq(w.svc.voice.speaking(0.3), false)
  eq(w.svc.voice.speaking(0.6), true)
  w.event("speaking", 0, 2000)
  w.event("spoke", 0)
  eq(w.svc.voice.speaking(0), false)
  w.svc.voice.holdFor(1.6)
  w.svc.voice.stop()
  same(w.kinds("hold"), { 1600 })
  eq(#w.kinds("stop"), 1)
  eq(w.stops, 1)
  eq(w.svc.voice.config.fish.timeout, 8, "别处读配置照旧")
end)

it("告诉扩展声音设置和不出声的理由，变了才发；静音马上发", function()
  local w = handed({ voice = true })
  w.svc.tick()
  same(w.kinds("config"), { { engine = "fish", vary = true, timeoutS = 8, sovitsRoot = "/home/user/natsume" } })
  same(w.kinds("gate"), { { muted = false, listening = false, meeting = false } })
  w.listening = true
  w.svc.tick()
  w.svc.setMuted(true)
  same(w.kinds("gate")[2], { muted = false, listening = true, meeting = false })
  same(w.kinds("gate")[3], { muted = true, listening = true, meeting = false })
end)

it("接管了 app-open：语音命令开始时请扩展先别说打开的应用", function()
  local w = handed({ voice = true, ["app-open"] = true })
  eq(w.svc.takes("app-open"), true)
  w.svc.turn("task_started")
  eq(#w.kinds("appHold"), 1)
end)

T.section("状态观察归扩展（PRO-1251）：按扩展的回报走")

-- natsume-desktop 的 remote 服务（假的）：记扩展叫它做了什么
local function fakeRemote()
  local r = { calls = {}, meeting = false, greet = true }
  function r.flags() return { meeting = r.meeting } end
  function r.menu() return r.drawn end
  function r.pick(id) r.calls[#r.calls + 1] = { "pick", id } end
  function r.config() return { greet = r.greet } end
  function r.said(kind, text) r.calls[#r.calls + 1] = { "said", kind, text } end
  function r.mark(key, value) r.calls[#r.calls + 1] = { "mark", key, value } end
  function r.nag(sit, meal) r.calls[#r.calls + 1] = { "nag", sit, meal } end
  function r.facts(what, cb) r.calls[#r.calls + 1] = { "facts", what }; cb({ tally = "今天。" }) end
  function r.state(state) r.calls[#r.calls + 1] = { "state", state and "given" or "gone", state and state.meeting } end
  return r
end

it("还不知道扩展接管了什么时，这几项先按着不起；声音不算在内", function()
  local w = handed({}, { noAnswer = true })
  for item in pairs(S.DESK_ITEMS) do eq(w.svc.takes(item), true, item) end
  eq(w.svc.takes("voice"), false)
end)

it("回报里没有的不算接管；接管了的才算", function()
  local w = handed({ voice = true, sitting = true }, { desk = fakeRemote() })
  eq(w.svc.takes("sitting"), true); eq(w.svc.takes("net"), false); eq(w.svc.takes("unlock"), false)
end)

it("接管了哪一项：不出声的理由和设置告诉扩展，变了才发；一项都没接管就不发", function()
  local none = handed({ voice = true }, { desk = fakeRemote() })
  none.svc.deskSpent("download"); none.svc.deskEvent("tea")
  eq(#none.kinds("desk"), 0); eq(#none.kinds("spent"), 0); eq(#none.kinds("deskEvent"), 0)
  local r = fakeRemote()
  local w = handed({ voice = true, net = true }, { desk = r })
  w.svc.tick(); w.svc.tellDesk()
  same(w.kinds("desk"), { "false" }); same(w.kinds("deskConfig"), { true })
  r.meeting = true
  w.svc.tellDesk()
  eq(#w.kinds("desk"), 2); eq(#w.kinds("deskConfig"), 1)
  w.svc.deskSpent("download"); w.svc.deskEvent("tea")
  same(w.kinds("spent"), { "download" }); same(w.kinds("deskEvent"), { "tea" })
end)

it("扩展的 said / mark / nag / ask 交给 remote；ask 的答复带着同一个编号回去", function()
  local r = fakeRemote()
  local w = handed({ voice = true, meal = true }, { desk = r })
  w.event("said", { kind = "meal", text = "……午饭呢？" })
  w.event("mark", { key = "greetDay", value = "2026-11-02" })
  w.event("nag", { sit = false, meal = true })
  w.event("ask", { id = 7, what = "bed" })
  same(r.calls, { { "said", "meal", "……午饭呢？" }, { "mark", "greetDay", "2026-11-02" }, { "nag", false, true }, { "facts", "bed" } })
  same(w.kinds("facts"), { { id = 7, facts = { tally = "今天。" } } })
end)

it("AIRI 从头没在跑：第一次看过就归这边，不一直压着等回答", function()
  local w = handed({}, { up = function() return false end, desk = fakeRemote() })
  for _, item in ipairs({ "shell", "claude", "files", "osuday", "study", "tally" }) do eq(w.svc.takes(item), false, item) end
end)

it("扩展断开：这几项马上回到这边，不等下一次回报", function()
  local up = true
  local w = handed({ voice = true, net = true, sitting = true }, { up = function() return up end, desk = fakeRemote() })
  eq(w.svc.takes("net"), true)
  up = false
  w.svc.tick()
  eq(w.svc.takes("net"), false); eq(w.svc.takes("sitting"), false)
  eq(w.svc.takes("voice"), true)
end)

it("扩展的观察进程停了（回报里没了）：下一跳就回到这边", function()
  local set = { voice = true, net = true }
  local w = handed({}, { moved = function() return set end, desk = fakeRemote() })
  eq(w.svc.takes("net"), true)
  set = { voice = true }
  w.svc.tick()
  eq(w.svc.takes("net"), false)
end)

it("taken：扩展回报了才算（读状态的那几项，回报前还在这边读）", function()
  local w = handed({}, { noAnswer = true })
  eq(w.svc.takes("game"), true); eq(w.svc.taken("game"), false)
  local v = handed({ voice = true, game = true }, { desk = fakeRemote() })
  eq(v.svc.taken("game"), true); eq(v.svc.taken("apps"), false)
end)

it("游戏、勿扰归扩展时这边只发 off；开会、没接管的照旧", function()
  local w = handed({ voice = true, game = true, focus = true }, { desk = fakeRemote() })
  w.sent = {}
  w.svc.quiet(true, "game"); w.svc.quiet(true, "dnd"); w.svc.quiet(true, "meeting"); w.svc.quiet(false, "game")
  same(w.kinds("quiet"), { "game off", "dnd off", "meeting on", "game off" })
  local v = handed({ voice = true }, { desk = fakeRemote() })
  v.sent = {}
  v.svc.quiet(true, "game"); v.svc.quiet(true, "dnd")
  same(v.kinds("quiet"), { "game on", "dnd on" })
end)

it("接管、交还时把开着的理由按新办法再说一遍；关着的不说", function()
  local set = { voice = true }
  local w = handed({}, { moved = function() return set end, desk = fakeRemote() })
  w.svc.quiet(true, "game")
  w.sent = {}
  set = { voice = true, game = true, focus = true }
  w.svc.tick()
  same(w.kinds("quiet"), { "game off" })
  w.sent = {}
  set = { voice = true }
  w.svc.tick()
  same(w.kinds("quiet"), { "game on" })
end)

it("接管了什么变了才发 desktop.owned", function()
  local set = { voice = true }
  local w = handed({}, { moved = function() return set end, desk = fakeRemote() })
  eq(#w.kinds("emit"), 1)
  w.svc.tick()
  eq(#w.kinds("emit"), 1)
  set = { voice = true, meeting = true }
  w.svc.tick()
  same(w.kinds("emit"), { "desktop.owned", "desktop.owned" })
end)

it("扩展报来的 state 交给 remote；扩展断开时交给它一个空的", function()
  local up, r = true, fakeRemote()
  local w = handed({ voice = true, meeting = true }, { up = function() return up end, desk = r })
  w.event("state", { meeting = true })
  up = false
  w.svc.tick()
  same(r.calls, { { "state", "given", true }, { "state", "gone" } })
end)

it("开会归扩展：开会时她算不在（藏她是扩展做的）；开始录音时马上告诉扩展", function()
  local w = handed({ voice = true, meeting = true }, { desk = fakeRemote() })
  eq(w.svc.visible(), true)
  w.meeting = true
  eq(w.svc.visible(), false)
  local v = handed({ voice = true }, { desk = fakeRemote() })
  v.meeting = true
  eq(v.svc.visible(), true, "没接管时藏她的是这边的 hide")
  w.svc.turn("listen_start")
  eq(w.timers[#w.timers].seconds, 0.1)
  v.svc.turn("listen_start")
  eq(#v.timers, 0)
end)

T.section("选项卡、提醒、日历归扩展（PRO-1329）")

it("回报里有 choice 才用扩展的卡；点了、收了各只回一次", function()
  eq(handed({ voice = true }).svc.takesCard(), false)
  local w = handed({ voice = true, choice = true })
  eq(w.svc.takesCard(), true)
  local got = {}
  local function pick(id) got[#got + 1] = id end
  local function gone() got[#got + 1] = "gone" end
  local id = w.svc.choices({ { id = "done", label = "完成" } }, 60000, pick, gone)
  same(w.kinds("choices"), { { id = id, n = 1, ttlMs = 60000 } })
  w.event("choice", { id = id, pick = "done" })
  w.event("choice", { id = id, pick = "done" })
  local other = w.svc.choices({ { id = "done", label = "完成" } }, 60000, pick, gone)
  w.event("choice", { id = other, gone = true })
  local mine = w.svc.choices({ { id = "done", label = "完成" } }, 60000, pick, gone)
  w.svc.choicesClose(mine)
  w.event("choice", { id = mine, gone = true })
  same(got, { "done", "gone" })
  same(w.kinds("choicesClose"), { mine })
end)

it("扩展断开：开着的卡算收掉，卡回到这边", function()
  local up, gone = true, 0
  local w = handed({ voice = true, choice = true }, { up = function() return up end })
  w.svc.choices({ { id = "done", label = "完成" } }, 60000, function() end, function() gone = gone + 1 end)
  up = false
  w.svc.tick()
  eq(gone, 1)
  eq(w.svc.takesCard(), false)
end)

it("提醒、日历刚归扩展时，把这边说过的单子交过去一次", function()
  local set = { voice = true }
  local ledger = { all = function() return { { h = "2b0dee9d", t = 1 } } end, merge = function() end }
  local w = handed({}, { moved = function() return set end, ledger = ledger })
  eq(#w.kinds("reminded"), 0)
  set = { voice = true, reminders = true }
  w.svc.tick()
  w.svc.tick()
  same(w.kinds("reminded"), { 1 })
end)

it("两次查看之间扩展重开过（控制口换了新的）：单子再交一次", function()
  local id = "a"
  local ledger = { all = function() return { { h = "2b0dee9d", t = 1 } } end, merge = function() end }
  local w = handed({ voice = true, reminders = true }, { identity = function() return id end, ledger = ledger })
  w.svc.tick()
  same(w.kinds("reminded"), { 1 })
  id = "b"
  w.svc.tick()
  w.svc.tick()
  same(w.kinds("reminded"), { 1, 1 })
end)

it("控制口没了、还没轮到下一次查看：提醒、日历和卡当场归这边", function()
  local online = true
  local w = handed({ voice = true, reminders = true, calendar = true, notice = true, choice = true }, { online = function() return online end })
  eq(w.svc.takes("reminders"), true); eq(w.svc.takesCard(), true)
  online = false
  eq(w.svc.takes("reminders"), false); eq(w.svc.takes("calendar"), false); eq(w.svc.takes("notice"), false)
  eq(w.svc.takesCard(), false)
  eq(w.svc.takes("voice"), true)
end)

it("问了两次没回：观察项归这边、她算不在；一回话就照它说的", function()
  local answer = true
  local w = handed({ voice = true, reminders = true }, { desk = fakeRemote() })
  local real = w.control.moved
  w.control.moved = function(done) if answer then real(done) end end
  answer = false
  w.svc.tick(); w.svc.tick()
  eq(w.svc.takes("reminders"), true, "问了两次还没回，先照上一次的回答")
  w.svc.tick()
  eq(w.svc.takes("reminders"), false); eq(w.svc.visible(), false)
  answer = true
  w.svc.tick()
  eq(w.svc.takes("reminders"), true); eq(w.svc.visible(), true)
end)

it("扩展说过的记进这边的单子；扩展要发的通知这边发", function()
  local merged, notes = {}, {}
  local w = handed({ voice = true, reminders = true }, {
    ledger = { all = function() return {} end, merge = function(list) for _, e in ipairs(list) do merged[#merged + 1] = e.h end end },
    notify = function(title, body, reminders) notes[#notes + 1] = { title, body, reminders } end,
  })
  w.event("reminded", { h = "2b0dee9d", t = 1 })
  w.event("notify", { title = "到点了", body = "交报告", reminders = true })
  same(merged, { "2b0dee9d" })
  same(notes, { { "到点了", "交报告", true } })
end)

T.section("菜单栏、摸头（PRO-1330）")

it("菜单栏归扩展：菜单变了才发；点的那一项交给 remote", function()
  local r = fakeRemote()
  r.drawn = { tip = "夏目" }
  local none = handed({ voice = true, net = true }, { desk = fakeRemote() })
  eq(#none.kinds("menu"), 0)
  local w = handed({ voice = true, menu = true }, { desk = r })
  w.svc.tick(); w.svc.tellDesk()
  same(w.kinds("menu"), { "夏目" })
  r.drawn = { tip = "夏目 · 专注中" }
  w.svc.tellDesk()
  same(w.kinds("menu"), { "夏目", "夏目 · 专注中" })
  w.event("pick", { id = "hide" })
  w.event("pick", {})
  same(r.calls, { { "pick", "hide" } })
end)

it("摸头归扩展：这边不挑话，扩展报 touch 也不说；没接管照旧", function()
  local w = handed({ voice = true, touch = true }, { desk = fakeRemote() })
  eq(w.svc.takes("touch"), true)
  w.sent = {}
  w.event("touch")
  same(w.kinds("line"), {}); same(w.kinds("say"), {})
  local v = handed({ voice = true }, { desk = fakeRemote() })
  v.sent = {}
  v.event("touch")
  eq(#v.kinds("line") + #v.kinds("say"), 1)
end)

T.done()

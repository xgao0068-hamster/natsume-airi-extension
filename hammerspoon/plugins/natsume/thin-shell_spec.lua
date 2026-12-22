-- 薄壳：plugins/natsume/thin-shell.lua（身体是扩展时的 natsume 服务）。
-- 不碰真套接字：控制口的客户端换成一个记录发出的命令的假件。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok, same = T.it, T.eq, T.ok, T.same
local S = require("plugins.natsume.thin-shell")

local function make(saved)
  local sent, events, saves = {}, {}, {}
  local settings = saved or {}
  local control = {}
  for _, kind in ipairs({ "show", "hide", "home" }) do
    control[kind] = function() sent[#sent + 1] = { type = kind }; return true end
  end
  function control.size(scale) sent[#sent + 1] = { type = "size", scale = scale }; return true end
  function control.say(text) sent[#sent + 1] = { type = "say", text = text }; return true end
  function control.react(name) sent[#sent + 1] = { type = "react", name = name }; return true end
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

it("react success 带台词：先 react smile，再 say", function()
  local svc, sent = make()
  svc.react("success", "打开了。")
  same(sent, { { type = "react", name = "smile" }, { type = "say", text = "打开了。" } })
end)

it("react failure 出 sad", function()
  local svc, sent = make()
  svc.react("failure", "没成。")
  eq(sent[1].name, "sad")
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
    "setBadge", "walk", "settle", "setHome", "windowMoved", "standOn", "gesture" }) do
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

it("speakOnly 马上告诉等着听开头的人：声音时长是 0", function()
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
  eq(sent[1].type, "react"); eq(sent[2].type, "say")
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
    '{"v":1,"type":"react","name":"smile"}', '{"v":1,"type":"say","text":"打开了。"}',
    '{"v":1,"type":"react","name":"sad"}', '{"v":1,"type":"say","text":"没成。"}',
    '{"v":1,"type":"hide"}',
  })
  eq(svc.owner, "extension")
  eq(#dropped, 5, "每个答完的连接放掉自己的计时器，不在插件里留着")
  eq(#timers, 5)
  svc.stop()
end)

T.done()

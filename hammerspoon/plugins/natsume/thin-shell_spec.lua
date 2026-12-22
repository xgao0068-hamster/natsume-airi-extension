-- 薄壳：plugins/natsume/thin-shell.lua（身体是扩展时的 natsume 服务）。
-- 不碰真套接字：控制口的客户端换成一个记录发出的命令的假件。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok, same = T.it, T.eq, T.ok, T.same
local S = require("plugins.natsume.thin-shell")

local function make()
  local sent = {}
  local control = {}
  for _, kind in ipairs({ "show", "hide", "home" }) do
    control[kind] = function() sent[#sent + 1] = { type = kind }; return true end
  end
  function control.size(scale) sent[#sent + 1] = { type = "size", scale = scale }; return true end
  function control.say(text) sent[#sent + 1] = { type = "say", text = text }; return true end
  function control.react(name) sent[#sent + 1] = { type = "react", name = name }; return true end
  function control.quiet(on, reason) sent[#sent + 1] = { type = "quiet", on = on, reason = reason }; return true end
  local svc = S.new({ control = control, ja = { marker = "ja" }, voice = { marker = "voice" }, log = function() end })
  return svc, sent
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
  for _, name in ipairs({ "turn", "feedback", "hush", "face", "setFacing", "clearBubble", "hold", "fade", "watchHover", "setWeather",
    "setBadge", "study", "tea", "walk", "settle", "setHome", "windowMoved", "standOn", "gesture" }) do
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
  for _, name in ipairs({ "lifted", "sitting", "walking", "busy", "away", "calm", "skipWhileEdge" }) do
    eq(svc[name](), false, name)
  end
  eq(svc.visible(), true)
  eq(svc.stayDesktop(), false)
  eq(svc.webview(), nil)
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
  ok(shown and shown ~= "")
end)

it("别的命令（聊天、动作）调了不报错、不发东西", function()
  local svc, sent = make()
  svc.command("chat"); svc.command("gesture:wave"); svc.command("editVocab"); svc.command(nil)
  eq(#sent, 0)
end)

T.section("接到总线上")

it("launcher.done 出 smile 和台词，launcher.fail 出 sad 和台词，natsume.command 走 command", function()
  local handlers, sockets, sent = {}, {}, {}
  local ctx = {
    on = function(event, fn) handlers[event] = fn end,
    after = function(_, fn) return { stop = function() end, fn = fn } end,
    use = function() return nil end,
  }
  hs.fs.attributes = function() return "socket" end
  hs.socket = { new = function()
    local s = {}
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
  for _, s in ipairs(sockets) do s.done() end
  same(sent, {
    '{"v":1,"type":"react","name":"smile"}', '{"v":1,"type":"say","text":"打开了。"}',
    '{"v":1,"type":"react","name":"sad"}', '{"v":1,"type":"say","text":"没成。"}',
    '{"v":1,"type":"hide"}',
  })
  eq(svc.owner, "extension")
  svc.stop()
end)

T.done()

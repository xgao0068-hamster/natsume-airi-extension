-- 薄壳这一侧的「谁在听」（PRO-1331）：什么时候把右 ⌥ 和麦克风交给扩展、什么时候还回来，扩展听到的事怎么走。
-- 控制口是假件，不碰真套接字。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, same = T.it, T.eq, T.same
local S = require("plugins.natsume.thin-shell")

local KEY = "zhimo.natsume.listenTaken"

-- world.up / world.answers / world.moved / world.identity 可以在两次 tick 之间改
local function make(saved, extra)
  local w = { up = true, answers = true, moved = { listen = true }, identity = "a", events = {}, files = {}, reloads = 0 }
  local settings = saved or {}
  w.saved = settings
  local control = {
    probe = function(done) done(w.up) end,
    identity = function() return w.identity end,
    listen = function(onEvent) w.event = onEvent end,
    moved = function(done)
      if not w.answers then return true end
      local set = {}
      for item, on in pairs(w.moved) do set[item] = on end
      done(set)
      return true
    end,
    listenFiles = function(vocabulary, private) w.files[#w.files + 1] = { vocabulary, private }; return true end,
  }
  setmetatable(control, { __index = function() return function() return true end end })
  local deps = {
    control = control,
    store = { get = function(k) return settings[k] end, set = function(k, v) settings[k] = v end },
    emit = function(name, ...) w.events[#w.events + 1] = { name, ... } end,
    listenFiles = function() return { vocabulary = "/home/user/voice-vocabulary.json", private = "/home/user/private-vocab.json" } end,
    reload = function() w.reloads = w.reloads + 1 end,
    log = function() end,
  }
  for k, v in pairs(extra or {}) do deps[k] = v end
  w.svc = S.new(deps)
  function w.tick(n) for _ = 1, n or 1 do w.svc.tick() end end
  function w.named(name)
    local out = {}
    for _, e in ipairs(w.events) do if e[1] == name then out[#out + 1] = e[2] end end
    return out
  end
  return w
end

T.section("交给扩展")

it("扩展回报里有 listen：每次问到都说一次，记在本机", function()
  local w = make()
  w.tick(3)
  same(w.named("listen.owner"), { true, true, true })
  eq(w.saved[KEY], true)
end)

it("从没交过：扩展没开、不回话、回报里没有 listen，都一句不说", function()
  local w = make()
  w.moved = { voice = true }
  w.tick(2)
  w.up = false
  w.tick(2)
  w.up, w.answers = true, false
  w.tick(5)
  same(w.named("listen.owner"), {})
  eq(w.saved[KEY], nil)
end)

T.section("还回来")

it("AIRI 没开：上次交过，第一次探不到就说还回来，只说一次", function()
  local w = make({ [KEY] = true })
  w.up = false
  w.tick(3)
  same(w.named("listen.owner"), { false })
  eq(w.saved[KEY], false)
end)

it("探测通但不回话：等 SILENT_LOOKS 次还没有就收回", function()
  local w = make()
  w.tick(1)
  w.answers = false
  w.tick(S.SILENT_LOOKS)
  same(w.named("listen.owner"), { true }, "还在等的这几次不动")
  w.tick(1)
  same(w.named("listen.owner"), { true, false })
  w.tick(3)
  same(w.named("listen.owner"), { true, false })
end)

it("启动时扩展就卡着：几次问不到也收回", function()
  local w = make({ [KEY] = true })
  w.answers = false
  w.tick(S.SILENT_LOOKS + 1)
  same(w.named("listen.owner"), { false })
end)

it("小程序连退三次：扩展照常回话，回报里没有 listen 了", function()
  local w = make()
  w.tick(1)
  w.moved = { voice = true }
  w.tick(2)
  same(w.named("listen.owner"), { true, false })
end)

T.section("扩展听到的事")

it("listen、turn、command、reload 各走各的", function()
  local w = make()
  w.tick(1)
  w.events = {}
  w.event("listen", { event = "listen", busy = true, mic = true, phase = "listen" })
  eq(w.named("listen.state")[1].busy, true)
  w.event("turn", { event = "turn", name = "listen_start", ear = true })
  eq(w.events[#w.events][1], "natsume.turn")
  eq(w.events[#w.events][2], "listen_start")
  same(w.events[#w.events][3], { ear = true })
  w.event("command", { event = "command", command = "bigger" })
  same(w.named("natsume.command"), { "bigger" })
  w.event("reload", { event = "reload" })
  eq(w.reloads, 1)
end)

it("react 和口令插件自己发的一样走", function()
  local w = make()
  w.tick(1)
  w.events = {}
  w.event("react", { event = "react", kind = "success", text = "好了。" })
  eq(w.events[1][1], "natsume.react")
  eq(w.events[1][2], "success")
  eq(w.events[1][3], "好了。")
end)

T.section("词表在哪")

it("一个套接字说一次，扩展重开再说", function()
  local w = make()
  w.tick(3)
  same(w.files, { { "/home/user/voice-vocabulary.json", "/home/user/private-vocab.json" } })
  w.identity = "b"
  w.tick(2)
  eq(#w.files, 2)
  w.up = false
  w.tick(1)
  w.up = true
  w.tick(1)
  eq(#w.files, 3)
end)

T.done()

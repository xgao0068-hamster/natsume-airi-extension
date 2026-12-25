-- 扩展在听的时候（PRO-1331）：右 ⌥ 和唤醒词让出去，服务照扩展说的答；没人续约就自己拿回来。
-- 不录音、不连网：录音和识别服务是记录用的假件。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok = T.it, T.eq, T.ok

local V = require("plugins.natsume-listen.vocab")
V.path = T.tmp .. "/voice-vocabulary.json"
T.write(V.path, [[{ "应用": { "Safari": [] } }]])
assert(V.load())
require("core.pinyin").setTable(T.pinyin)

local handlers = {}
local ctx = {
  use = function() return nil end,
  emit = function() end,
  on = function(ev, fn) handlers[ev] = handlers[ev] or {}; table.insert(handlers[ev], fn) end,
}
local function emit(ev, ...) for _, fn in ipairs(handlers[ev] or {}) do fn(...) end end

local tapFn
local newTap = hs.eventtap.new
hs.eventtap.new = function(types, fn) tapFn = fn; return newTap(types, fn) end

-- 上次问到是扩展在听：起来时先等着
hs.settings.set("zhimo.natsume.listenTaken", true)

local L = require("plugins.natsume-listen.listen")
L.config.logDir = T.tmp .. "/logs"
L.tipShow, L.tipHide = function() end, function() end
local opened = 0
L.mic.open = function() opened = opened + 1; return nil, "测试里不录" end
local asr = 0
L.ensureASR = function() asr = asr + 1 end
L.start(ctx)
local W = require("plugins.natsume-listen.wake")

local function blocked() return W.status().hard["扩展在听"] == true end
local function press()
  local e = {
    getType = function() return hs.eventtap.event.types.flagsChanged end,
    getKeyCode = function() return 61 end,
    getFlags = function() return { alt = true } end,
  }
  return tapFn(e)
end
local function release()
  local e = {
    getType = function() return hs.eventtap.event.types.flagsChanged end,
    getKeyCode = function() return 61 end,
    getFlags = function() return {} end,
  }
  return tapFn(e)
end
local function expire()
  local n = 0
  for _, t in ipairs(T.fake.timers) do
    if t.running and t.sec == L.LEASE then t.running = false; n = n + 1; t.fn() end
  end
  return n
end

it("起来时记着是扩展在听：唤醒挡住，右 ⌥ 不收", function()
  eq(L.extOwns(), true)
  ok(blocked())
  eq(press(), false)
  eq(opened, 0)
  eq(L.busy() == true, false)
  eq(L.wakeStatus().text, "AIRI 的扩展在听")
end)

it("忙不忙、麦克风占没占，照扩展说的", function()
  emit("listen.state", { busy = true, mic = true })
  eq(L.busy(), true)
  eq(L.micHeld(), true)
  emit("listen.state", { busy = false, mic = false })
  eq(L.busy() == true, false)
  eq(L.micHeld(), false)
end)

it("录声纹到扩展那边录", function()
  local started, why = L.voiceprintEnroll(function() end)
  eq(started, false)
  ok(why:find("扩展", 1, true), why)
end)

it("续约的只留最后一个计时器；到点没续就自己听", function()
  emit("listen.owner", true)
  emit("listen.owner", true)
  emit("listen.state", { busy = true, mic = true })
  local before = asr
  eq(expire(), 1)
  eq(L.extOwns(), false)
  eq(blocked(), false)
  eq(asr, before + 1)
  eq(L.busy() == true, false, "扩展说过的不再算数")
  press()
  eq(opened, 1)
  release()
end)

it("薄壳说还回来：马上拿回，之后到点没有别的事", function()
  emit("listen.owner", true)
  eq(L.extOwns(), true)
  emit("listen.owner", false)
  eq(L.extOwns(), false)
  eq(blocked(), false)
  eq(expire(), 0)
end)

it("按着右 ⌥ 时扩展接手：这一下当没按", function()
  local h = { path = T.tmp .. "/a.wav", started = false }
  L.mic.open = function() return h end
  local cancelled = 0
  L.mic.cancel = function() cancelled = cancelled + 1 end
  press()
  eq(L.busy(), true)
  emit("listen.owner", true)
  eq(cancelled, 1)
  eq(L.busy() == true, false)
  emit("listen.owner", false)
end)

T.done()

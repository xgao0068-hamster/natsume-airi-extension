-- Voice commands while the launcher is handed to Raycast (core/launcher-owner.lua): there is no `launcher` service.
-- Each command that needs the launcher says so (a failure reaction and a tip) or takes another way. None of them
-- throws, and none of them is silent. The launcher and Natsume are fakes; nothing is recorded and nothing goes online.
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, has, ok = T.it, T.eq, T.has, T.ok

local V = require("plugins.natsume-listen.vocab")
V.path = T.tmp .. "/voice-vocabulary.json"
T.write(V.path, [[{
  "应用": { "Safari": [] },
  "快捷指令": [ { "说": "打开课表", "做": { "启动器": "课表" } } ]
}]])
assert(V.load())
require("core.pinyin").setTable(T.pinyin)

local calls = {}
local N = {
  react = function(kind, line) calls[#calls + 1] = "react " .. kind .. " " .. tostring(line) end,
  turn = function() end,
}
local ctx = {
  use = function(name) if name == "natsume" then return N end end,   -- no launcher service
  emit = function(ev, a) calls[#calls + 1] = ev .. " " .. tostring(a) end,
}
local opened = {}
hs.application.launchOrFocus = function(name) opened[#opened + 1] = name; return name ~= "没有这个应用" end
hs.reload = function() calls[#calls + 1] = "hs.reload" end

local L = require("plugins.natsume-listen.listen")
L.config.logDir = T.tmp .. "/logs"
L.start(ctx)
T.fake.reset()

local tips = {}
L.tipShow = function(_, text) tips[#tips + 1] = text end
L.tipHide = function() end

local function judge(text) calls, tips = {}, {}; return L.rules(text) end
-- the rule runs without an error, and the user hears that the launcher is off
local function refuses(text, kind)
  local r = judge(text)
  eq(r.kind, kind or "now", "「" .. text .. "」 kind (why: " .. tostring(r.why) .. ")")
  local good, err = pcall(r.run)
  ok(good, "「" .. text .. "」 run threw: " .. tostring(err))
  ok(#calls == 1 and calls[1]:find("react failure 启动器关着", 1, true), "「" .. text .. "」 reaction: " .. table.concat(calls, " | "))
  ok(#tips == 1, "「" .. text .. "」 shows a tip")
end

T.section("the commands that need the launcher say so")

it("search (with a word, with no word, in English)", function()
  refuses("搜索 天气"); refuses("搜一下天气"); refuses("搜索"); refuses("search for lua patterns")
end)

it("close or quit an app (it is confirmed in the launcher)", function()
  refuses("关掉 微信"); refuses("quit Google Chrome")
end)

it("play, pause, next (the player is a launcher plugin)", function()
  for _, w in ipairs({ "播放", "暂停", "下一首", "上一首" }) do
    local r = judge(w)
    eq(r.kind, "do", w)
    local good, err = pcall(r.run)
    ok(good, w .. " threw: " .. tostring(err))
    ok(calls[1] and calls[1]:find("react failure 启动器关着", 1, true), w .. " reaction: " .. tostring(calls[1]))
    ok(#tips == 1, w .. " shows a tip")
  end
end)

it("a voice shortcut that opens the launcher", function()
  calls, tips = {}, {}
  L.runShortcut({ ["do"] = { ["launcher"] = "课表" } })
  ok(calls[1] and calls[1]:find("react failure 启动器关着", 1, true), tostring(calls[1]))
  ok(#tips == 1)
end)

it("a sentence that only the launcher could show (no model, unclear)", function()
  calls, tips = {}, {}
  L.config.useDeepseek = false
  L.handle("嗯嗯那个什么东西")
  ok(calls[1] and calls[1]:find("react failure 启动器关着", 1, true), tostring(calls[1]))
  L.config.useDeepseek = nil
end)

T.section("the commands that take another way")

it("reload Hammerspoon reloads it without the launcher", function()
  local r = judge("重载一下")
  eq(r.kind, "do"); eq(r.label, "重载 Hammerspoon")
  local timers = #T.fake.timers
  ok(pcall(r.run))
  eq(#T.fake.timers, timers + 1, "the reload is scheduled")
  eq(#calls, 0, "no failure")
end)

it("open an app by its name through the system", function()
  local r = judge("打开 Safari")
  eq(r.kind, "do"); eq(r.app, true)
  r.run()
  eq(opened[#opened], "Safari")
  eq(calls[1], "react success 好了。")
  r = judge("打开 没有这个应用"); calls = {}
  r.run()
  ok(calls[1] and calls[1]:find("react failure 没找到这个应用", 1, true), tostring(calls[1]))
  ok(not calls[1]:find("没有这个应用", 1, true), "the app name is not in the spoken line")
end)

T.section("the commands that never needed it")

it("Natsume commands and the shortcut that opens a URL are the same", function()
  local r = judge("变大")
  eq(r.kind, "do"); r.run()
  eq(calls[1], "natsume.command bigger")
end)

T.done()

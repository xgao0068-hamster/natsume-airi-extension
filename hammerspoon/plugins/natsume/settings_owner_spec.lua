-- 设置归扩展以后 Hammerspoon 这一侧（PRO-1332，moved 的 settings）：core/settings.lua 把写入交出去，
-- 薄壳（thin-shell.lua）告诉扩展文件在哪、转交改动、开新窗口。扩展接管了，这边就不自己写、不开旧面板；扩展不在就照旧。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok, has, same = T.it, T.eq, T.ok, T.has, T.same
local S = require("core.settings")
local shell = require("plugins.natsume.thin-shell")

S.path = T.tmp .. "/settings.json"

local function boot(text)
  T.write(S.path, text)
  S.setDelegate(nil)
  S.start(function() end)
  local cfg = { backAfter = 10, greet = true }
  S.declare("natsume-desktop", {
    { key = "desktop.greet", kind = "bool" },
    { key = "desktop.backAfter", kind = "int", min = 0, max = 240 },
  }, cfg, 45)
  return cfg
end

T.section("core/settings：写入交给扩展")

it("交得出去：文件不在这边写，只交改了的那一项；这边的值马上就是新的", function()
  local cfg = boot('{ "desktop.greet": false }')
  local got = {}
  S.setDelegate(function(set, remove) got[#got + 1] = { set = set, remove = remove }; return true end)
  local before = T.read(S.path)
  eq(S.set("desktop.backAfter", 20), 20)
  eq(T.read(S.path), before, "扩展是唯一写文件的那个")
  eq(#got, 1)
  same(got[1].set, { ["desktop.backAfter"] = 20 })
  same(got[1].remove, {})
  eq(cfg.backAfter, 20)
end)

it("改回默认：交出去的是「删掉这一项」", function()
  boot('{ "desktop.greet": false }')
  local got
  S.setDelegate(function(set, remove) got = { set = set, remove = remove }; return true end)
  S.set("desktop.greet", true)
  same(got.set, {})
  same(got.remove, { "desktop.greet" })
end)

it("扩展不在（delegate 回 false）：照旧自己写", function()
  boot('{}')
  S.setDelegate(function() return false end)
  S.set("desktop.backAfter", 30)
  has(T.read(S.path), '"desktop.backAfter": 30')
  S.setDelegate(nil)
end)

it("没送到时补写：只动那几项，别的键留着", function()
  boot('{ "desktop.greet": false, "other.key": 1 }')
  S.writeBack({ ["desktop.backAfter"] = 40 }, { "desktop.greet" })
  local text = T.read(S.path)
  has(text, '"desktop.backAfter": 40')
  has(text, '"other.key": 1')
  ok(not text:find("desktop.greet", 1, true), "删掉的那项还在")
end)

T.section("薄壳：接管了就不自己写、不开旧面板")

local function world(opts)
  local w = { sent = {}, store = {}, later = {}, back = {}, panel = 0, forgot = 0, moved = opts.moved or {}, up = true }
  local function record(kind, value) w.sent[#w.sent + 1] = { kind, value } end
  local control = {}
  for _, kind in ipairs({ "show", "hide", "home", "unlisten", "react", "act", "speak", "quiet" }) do
    control[kind] = function() record(kind); return true end
  end
  function control.size(scale) record("size", scale); return true end
  function control.probe(done) done(w.up) end
  function control.online() return w.up end
  function control.identity() return "a" end
  function control.listen(onEvent) w.event = onEvent end
  function control.settingsFile(path, read) record("file", { path, read }); return true end
  function control.moved(done) record("moved"); done(w.moved) end
  function control.settingSet(values, remove, delivered)
    record("set", { values = values, remove = remove })
    delivered(not opts.refuse)
    return true
  end
  function control.openSettings() record("open"); return true end
  w.svc = shell.new({
    control = control,
    store = { get = function(key) return w.store[key] end, set = function(key, value) w.store[key] = value end },
    after = function(_, fn) w.later[#w.later + 1] = fn end,
    settings = function()
      return {
        path = "/home/user/prefs/settings.json", read = "/home/user/prefs/settings.json",
        delegate = function(fn) w.delegate = fn end,
        writeBack = function(set, remove) w.back[#w.back + 1] = { set = set, remove = remove } end,
      }
    end,
    openPanel = function() w.panel = w.panel + 1 end,
    forgetKeys = function() w.forgot = w.forgot + 1 end,
    log = function() end,
  })
  function w.flush() local list = w.later; w.later = {}; for _, fn in ipairs(list) do fn() end end
  function w.kinds()
    local out = {}
    for _, s in ipairs(w.sent) do out[#out + 1] = s[1] end
    return table.concat(out, " ")
  end
  local ctx = { use = function(name) if name == "panel" then return { open = function() w.panel = w.panel + 1 end } end end }
  function w.command(cmd) w.svc.command(cmd, ctx) end
  return w
end

it("先告诉扩展文件在哪，再问它接了什么", function()
  local w = world({ moved = { settings = true } })
  w.svc.tick()
  local kinds = w.kinds()
  ok(kinds:find("file moved", 1, true), kinds)
  ok(w.delegate, "接管了却没把写入交出去")
end)

it("接管了：一次来的几项只发一行", function()
  local w = world({ moved = { settings = true } })
  w.svc.tick()
  eq(w.delegate({ ["desktop.perHour"] = 1 }, {}), true)
  eq(w.delegate({ ["desktop.meal"] = false }, { "desktop.mode" }), true)
  w.flush()
  local lines = {}
  for _, s in ipairs(w.sent) do if s[1] == "set" then lines[#lines + 1] = s[2] end end
  eq(#lines, 1)
  same(lines[1].values, { ["desktop.perHour"] = 1, ["desktop.meal"] = false })
  same(lines[1].remove, { "desktop.mode" })
  eq(#w.back, 0)
end)

it("发了扩展没收：这边补写", function()
  local w = world({ moved = { settings = true }, refuse = true })
  w.svc.tick()
  w.delegate({ ["desktop.perHour"] = 1 }, {})
  w.flush()
  eq(#w.back, 1)
  same(w.back[1].set, { ["desktop.perHour"] = 1 })
end)

it("接管了：「夏目设置」开 AIRI 里的窗口，不开旧面板；窗口里的按钮才开旧面板", function()
  local w = world({ moved = { settings = true } })
  w.svc.tick()
  w.command("settings")
  ok(w.kinds():find("open", 1, true))
  eq(w.panel, 0)
  w.event("panel", { event = "panel" })
  eq(w.panel, 1)
end)

it("没接管：不交写入，「夏目设置」照旧开旧面板", function()
  local w = world({ moved = {} })
  w.svc.tick()
  eq(w.delegate, nil)
  w.command("settings")
  eq(w.panel, 1)
  ok(not w.kinds():find("open", 1, true))
end)

it("扩展没了：写入马上回到这边", function()
  local w = world({ moved = { settings = true } })
  w.svc.tick()
  local delegate = w.delegate
  w.up = false
  w.svc.tick()
  eq(delegate({ ["desktop.perHour"] = 1 }, {}), false)
end)

it("窗口里改的大小、出声、藏起来，这边照着记；大小归扩展记，重连时不再告诉它", function()
  local w = world({ moved = { settings = true } })
  w.svc.tick()
  w.event("local", { event = "local", scale = 1.5, muted = true, hidden = true })
  eq(w.store["zhimo.natsume.extensionScale"], 1.5)
  eq(w.store["zhimo.natsume.muted"], true)
  eq(w.store["zhimo.natsume.hidden"], true)
  eq(w.svc.muted(), true)
  w.sent = {}
  w.svc.sync()
  ok(not w.kinds():find("size", 1, true), w.kinds())
  w.event("keys", { event = "keys" })
  eq(w.forgot, 1)
end)

T.done()

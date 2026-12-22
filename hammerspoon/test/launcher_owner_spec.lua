-- Who owns the ⌘Space key (core/launcher-owner.lua) and what the switch does to the plugin boot.
-- The file `launcher-owner` with the word `raycast` turns the whole launcher group of plugins.json off.
-- Everything else keeps the launcher. The other plugins (Natsume, the desktop watchers, the reminders,
-- the voice commands, the settings panel, the menu bar clock) start in both states.
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "framework.lua")
local it, eq, ok, same = T.it, T.eq, T.ok, T.same
local LO = require("core.launcher-owner")
local core = require("core")

T.section("the file: content -> owner")

local cases = {
  { "raycast", "raycast" }, { "raycast\n", "raycast" }, { "  raycast \r\n", "raycast" }, { "\traycast", "raycast" },
  { "Raycast", "hammerspoon" }, { "RAYCAST", "hammerspoon" }, { "raycast extra", "hammerspoon" }, { "raycast raycast", "hammerspoon" },
  { "hammerspoon", "hammerspoon" }, { "hammerspoon\n", "hammerspoon" }, { "", "hammerspoon" }, { "\n", "hammerspoon" },
  { "extension", "hammerspoon" }, { "rayc", "hammerspoon" }, { ("raycast"):rep(10), "hammerspoon" },
  { "raycast" .. (" "):rep(80), "hammerspoon" },   -- longer than 64 bytes is not a valid value, even with spaces only
}
for _, c in ipairs(cases) do
  it(string.format("%q -> %s", c[1], c[2]), function()
    eq(LO.parse(c[1]), c[2], "parse")
    local path = T.tmp .. "/owner-" .. #c[1] .. "-" .. c[1]:gsub("[^%w]", "_")
    T.write(path, c[1])
    eq(LO.read(path), c[2], "read")
  end)
end

it("a missing file, a file that cannot be opened, and an error while opening keep the launcher", function()
  eq(LO.read(T.tmp .. "/missing"), "hammerspoon")
  eq(LO.read("/x", function() return nil, "denied", 13 end), "hammerspoon")
  eq(LO.read("/x", function() error("boom") end), "hammerspoon")
  eq(LO.parse(nil), "hammerspoon"); eq(LO.parse(5), "hammerspoon")
end)

it("the path is under the natsume folder of Application Support", function()
  eq(LO.path("/home/user/Library/Application Support"), "/home/user/Library/Application Support/natsume/launcher-owner")
end)

T.section("plugins.json and the declared dependencies")

local manifest = assert(core.readManifest(T.root .. "/plugins.json"))
local byName = {}
for _, e in ipairs(manifest) do byName[e.name] = e end

-- `deps` and `after` of a plugin, read from the first non-comment line of its init.lua that declares them
local function declared(name, key)
  local text = assert(T.read(T.root .. "/plugins/" .. name .. "/init.lua"))
  for line in text:gmatch("[^\n]+") do
    if not line:match("^%s*%-%-") then
      local body = line:match("^%s*" .. key .. "%s*=%s*{(.-)}")
      if body then
        local list = {}
        for n in body:gmatch('"([^"]+)"') do list[#list + 1] = n end
        return list
      end
    end
  end
  return {}
end

local KEEP = { "natsume-reminders", "natsume-listen", "natsume", "natsume-desktop", "natsume-settings", "menuclock" }

it("the group is exactly `launcher` and every `launcher-*` plugin", function()
  local n = 0
  for _, e in ipairs(manifest) do
    local isLauncher = e.name == "launcher" or e.name:match("^launcher%-") ~= nil
    eq(e.group, isLauncher and "launcher" or nil, e.name)
    if isLauncher then n = n + 1 end
  end
  eq(n, 11)
end)

it("no plugin outside the group needs a plugin of the group (this fails on the old `natsume` that needed `launcher`)", function()
  for _, name in ipairs(KEEP) do
    ok(byName[name], name .. " is in the manifest")
    for _, dep in ipairs(declared(name, "deps")) do
      ok(not (byName[dep] and byName[dep].group == "launcher"), name .. " needs " .. dep)
    end
  end
end)

it("`natsume` starts after `launcher` when both run (after, not deps)", function()
  same(declared("natsume", "after"), { "launcher" })
  local order = core.sort({ { name = "natsume", after = { "launcher" } }, { name = "launcher" } })
  same(order, { "launcher", "natsume" })
end)

it("`after` is only an order: a missing, a failed, or a switched-off plugin does not skip the one that names it", function()
  local order, skip = core.sort({ { name = "natsume", after = { "launcher" } } })
  same(order, { "natsume" }); eq(next(skip), nil, "no skip")
  order, skip = core.sort({ { name = "natsume", after = { "launcher" } }, { name = "launcher", deps = { "nothing" } } })
  same(order, { "natsume" }); ok(skip.launcher, "launcher itself is skipped")
  order = core.sort({ { name = "a", after = { "b" } }, { name = "b", after = { "a" } } })   -- a ring of `after` does not hang
  eq(#order, 2)
end)

T.section("boot with the real manifest and the real dependencies")

-- Real names, real `deps` and `after`, a start that does nothing.
local function bootAs(owner)
  local started = {}
  core.boot({
    launcherOwner = owner,
    noSlowPatch = true,
    disabled = {},
    load = function(name)
      return {
        name = name, deps = declared(name, "deps"), after = declared(name, "after"),
        start = function() started[#started + 1] = name; return { name = name } end, stop = function() end,
      }
    end,
  })
  return started
end
local function state(name) for _, r in ipairs(core.status()) do if r.name == name then return r end end end

it("the launcher stays when the file says anything but `raycast`", function()
  for _, owner in ipairs({ "hammerspoon" }) do
    local started = bootAs(owner)
    eq(#started, #manifest, "every plugin starts")
    for _, e in ipairs(manifest) do eq(state(e.name).state, "起了", e.name) end
    local at = {}
    for i, n in ipairs(started) do at[n] = i end
    ok(at.launcher < at.natsume, "launcher before natsume")
  end
end)

it("raycast: the 11 launcher plugins are off with the reason, every other plugin starts", function()
  local started = bootAs("raycast")
  eq(core.launcherOwner, "raycast")
  for _, e in ipairs(manifest) do
    if e.group == "launcher" then
      eq(state(e.name).state, "关了", e.name)
      ok(state(e.name).reason:find("Raycast", 1, true), e.name .. " says why")
    end
  end
  for _, name in ipairs(KEEP) do eq(state(name).state, "起了", name) end
  eq(#started, #KEEP)
  for _, n in ipairs(started) do ok(not n:match("^launcher"), n .. " must not start") end
  eq(core.use("launcher"), nil, "no launcher service")
end)

it("raycast: the settings panel cannot switch a launcher plugin back on", function()
  bootAs("raycast")
  local done, why = core.enable("launcher-fx")
  eq(done, false)
  ok(why and why:find("Raycast", 1, true), "the reason is the switch")
  eq(state("launcher-fx").state, "关了")
  local ok2 = core.enable("launcher")
  eq(ok2, false)
  eq(state("launcher").state, "关了")
end)

it("one switch back: with the file gone the launcher plugins start again", function()
  bootAs("raycast")
  local started = bootAs("hammerspoon")
  eq(#started, #manifest)
  eq(state("launcher").state, "起了")
end)

it("the boot reads the file when no owner is given", function()
  local paths = require("core.paths")
  local was = paths.support
  paths.support = T.tmp .. "/support"
  os.execute("mkdir -p '" .. paths.support .. "/natsume'")
  T.write(LO.path(paths.support), "raycast\n")
  bootAs(nil)
  eq(core.launcherOwner, "raycast")
  eq(state("launcher").state, "关了")
  T.write(LO.path(paths.support), "hammerspoon\n")
  bootAs(nil)
  eq(core.launcherOwner, "hammerspoon")
  eq(state("launcher").state, "起了")
  paths.support = was
end)

T.done()

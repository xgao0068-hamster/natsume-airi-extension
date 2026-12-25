-- The retired switch (core/retired.lua) and what init.lua does with it.
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "framework.lua")
local it, eq, ok = T.it, T.eq, T.ok
local R = require("core.retired")

T.section("the file hammerspoon-off")

it("the path is under the natsume folder of Application Support", function()
  eq(R.path("/home/user/Library/Application Support"), "/home/user/Library/Application Support/natsume/hammerspoon-off")
end)

it("only the presence of the file counts", function()
  local path = T.tmp .. "/hammerspoon-off"
  eq(R.off(path), false, "no file")
  T.write(path, "")
  eq(R.off(path), true, "an empty file")
  T.write(path, "autoLaunch=true\n")
  eq(R.off(path), true, "a file with text")
  os.remove(path)
  eq(R.off(path), false, "deleted again")
end)

it("a file that cannot be opened keeps Hammerspoon starting", function()
  eq(R.off("/x", function() return nil, "denied", 13 end), false)
  eq(R.off("/x", function() error("boom") end), false)
end)

T.section("init.lua")

-- Runs init.lua with a core that only counts its boot.
local function start(retired)
  local kept = { core = package.loaded.core, retired = package.loaded["core.retired"], ipc = package.loaded["hs.ipc"] }
  local boots = 0
  package.loaded.core = { boot = function() boots = boots + 1 end }
  package.loaded["core.retired"] = { off = function() return retired end }
  package.loaded["hs.ipc"] = true
  core = nil
  local done, err = pcall(dofile, T.root .. "/init.lua")
  local global = core
  core = nil
  package.loaded.core, package.loaded["core.retired"], package.loaded["hs.ipc"] = kept.core, kept.retired, kept.ipc
  ok(done, err)
  return boots, global
end

it("retired: nothing is started", function()
  local boots, global = start(true)
  eq(boots, 0)
  eq(global, nil)
end)

it("not retired: the core starts", function()
  eq(start(false), 1)
end)

T.done()

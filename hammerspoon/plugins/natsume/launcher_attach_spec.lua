-- `natsume` does not need the launcher to start (PRO-1044). It hangs its commands on the launcher when the service
-- exists, and hangs them again when the launcher starts later (core.reload("launcher")). The real body is a stub here.
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok = T.it, T.eq, T.ok

require("core.paths").support = T.tmp   -- no body-owner file: the body is the stub
package.loaded["plugins.natsume.natsume"] = { start = function() return { stop = function() end } end }
local plugin = dofile(T.root .. "/plugins/natsume/init.lua")

it("it starts with no launcher, and has no hard dependency on it", function()
  eq(plugin.deps, nil, "deps")
  eq(plugin.after[1], "launcher", "after")
  local bus = require("core.bus").new()
  local ctx = {
    here = T.root .. "/plugins/natsume/", use = function() return nil end,
    on = bus.on, emit = bus.emit, provide = function() end,
  }
  ok(pcall(plugin.start, ctx))
  plugin.stop()
end)

it("the commands are hung when the launcher exists, once per launcher, and taken off at stop", function()
  local bus = require("core.bus").new()
  local launcher
  local ctx = {
    here = T.root .. "/plugins/natsume/", use = function(name) if name == "launcher" then return launcher end end,
    on = bus.on, emit = bus.emit, provide = function() end,
  }
  local function instance()
    local l = { added = 0, removed = 0, hide = function() end }
    function l.register(part) l.added = l.added + 1; l.part = part; return function() l.removed = l.removed + 1 end end
    return l
  end
  plugin.start(ctx)
  local first = instance()
  launcher = first
  bus.emit("launcher.start"); bus.emit("launcher.start")
  eq(first.added, 1); eq(first.part.name, "natsume")
  launcher = instance()                 -- the launcher reloaded: a new service
  bus.emit("launcher.start")
  eq(first.removed, 1); eq(launcher.added, 1)
  plugin.stop()
  eq(launcher.removed, 1)
end)

it("the launcher was there first: the commands are hung at start", function()
  local bus = require("core.bus").new()
  local l = { added = 0, removed = 0, hide = function() end }
  function l.register() l.added = l.added + 1; return function() l.removed = l.removed + 1 end end
  plugin.start({ here = T.root .. "/plugins/natsume/", use = function() return l end, on = bus.on, emit = bus.emit, provide = function() end })
  eq(l.added, 1)
  plugin.stop()
  eq(l.removed, 1)
end)

T.done()

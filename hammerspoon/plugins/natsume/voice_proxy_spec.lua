-- voice.lua: a synthesis request follows the HTTPS proxy of the system. curl does not read it by itself.
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok = T.it, T.eq, T.ok

local V = require("plugins.natsume.voice")
V.config.cache = T.tmp .. "/tts"
V.config.logDir = T.tmp .. "/logs"
package.loaded["core.keychain"] = { read = function(_, cont) cont("test-key") end }

-- The fake hs has no SHA1. The cache only needs a name per sentence.
hs.hash.SHA1 = function(s)
  local n = 0
  for i = 1, #s do n = (n * 31 + s:byte(i)) % 2147483647 end
  return string.format("%040d", n)
end

local proxies, reads = {}, 0
hs.network = { configuration = { open = function()
  return { proxies = function()
    reads = reads + 1
    if proxies == "broken" then error("no dynamic store") end
    return proxies
  end }
end } }

local count = 0
local function request()
  T.fake.reset()
  count = count + 1
  V.synth("テスト" .. count, function() end, "播句")
  local task = T.fake.tasks[#T.fake.tasks]
  eq(task.path, V.config.curl)
  return task
end
local function argv(task) return table.concat(task.args, " ") end

it("the proxy is on: the request goes through it", function()
  proxies = { HTTPSEnable = 1, HTTPSProxy = "192.0.2.10", HTTPSPort = 3128 }
  local task = request()
  T.has(task.input, 'proxy = "http://192.0.2.10:3128"')
  T.has(task.input, "Authorization: Bearer test-key")
  ok(not argv(task):find("test-key", 1, true), "the key is not on the command line")
  ok(not (task.input .. argv(task)):find("insecure", 1, true), "the certificate check stays on")
end)

it("the proxy is off: the request is direct", function()
  proxies = { HTTPSEnable = 0, HTTPSProxy = "192.0.2.10", HTTPSPort = 3128 }
  ok(not request().input:find("proxy", 1, true))
end)

it("the settings cannot be read: the request is direct", function()
  proxies = "broken"
  local task = request()
  ok(not task.input:find("proxy", 1, true))
  T.has(task.input, "url = ")
end)

it("the settings are read for each request", function()
  local before = reads
  proxies = {}
  ok(not request().input:find("proxy", 1, true))
  proxies = { HTTPSEnable = 1, HTTPSProxy = "2001:db8::1", HTTPSPort = 8080 }
  T.has(request().input, 'proxy = "http://[2001:db8::1]:8080"')
  eq(reads - before, 2)
end)

T.done()

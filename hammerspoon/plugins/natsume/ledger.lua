-- 说过了的待办和日程（和扩展 extension/watch/ledger.ts 同一份规矩）：每件只由一边说一次，AIRI 重启、接管换边时也一样。
-- 一条是 { h = 指纹, t = 记下的时刻, again = 还要说一次的时刻（等着说、或点了「稍后」）, snoozed = 稍后过一次 }；
-- 只有指纹和时刻，没有标题、没有 id。存本机设置（core/store.lua），两个插件（natsume-reminders、natsume-desktop）用同一份。
local store = require("core.store")

local L = {}
L.KEY = "zhimo.natsume.ledger"
L.SWEEP = 30 * 60      -- 这么久以内到点、两边都没记过的，接手的一边补说
L.KEEP = 3 * 86400
L.MAX = 60             -- 最多记这么多条（一条命令也就带这么多）

-- "<种类 r|e>:<id>@<时刻>" 的 32 位 FNV-1a，8 个十六进制字符
function L.hash(kind, id, time)
  local s = string.format("%s:%s@%d", kind, tostring(id), math.floor(tonumber(time) or 0))
  local h = 0x811c9dc5
  for i = 1, #s do h = ((h ~ s:byte(i)) * 0x01000193) & 0xffffffff end
  return string.format("%08x", h)
end

local data
local function load(t)
  if data then return data end
  local v = store.get(L.KEY)
  if type(v) ~= "table" or type(v.since) ~= "number" then
    v = { since = t or os.time(), entries = {} }
    store.set(L.KEY, v)
  end
  v.entries = v.entries or {}
  data = v
  return data
end

function L.since() return load().since end

function L.get(h)
  for _, e in ipairs(load().entries) do if e.h == h then return e end end
  return nil
end

-- 说过了或收掉了，没有还等着的
function L.isDone(h)
  local e = L.get(h)
  return e ~= nil and e.again == nil
end

local function set(entry)
  local d = load()
  local kept = {}
  for _, e in ipairs(d.entries) do
    if e.h ~= entry.h and entry.t - e.t < L.KEEP then kept[#kept + 1] = e end
  end
  kept[#kept + 1] = entry
  table.sort(kept, function(a, b) return a.t < b.t end)
  while #kept > L.MAX do table.remove(kept, 1) end
  d.entries = kept
  store.set(L.KEY, d)
end

function L.done(h, t)
  local before = L.get(h)
  if before and before.again == nil then return end
  set({ h = h, t = t or os.time(), snoozed = before and before.snoozed or nil })
end

-- 点了「稍后」：again 那一刻再说一次
function L.later(h, t, again) set({ h = h, t = t, again = again, snoozed = true }) end

-- 到点了还没说出来（攒着、人不在）：下一个能说的一边接着说
function L.wait(h, t)
  if not L.get(h) then set({ h = h, t = t, again = t }) end
end

-- 收下另一边记的。返回变了没有
function L.merge(entries)
  local changed = false
  for _, e in ipairs(entries or {}) do
    if type(e) == "table" and type(e.h) == "string" and e.h:match("^%x%x%x%x%x%x%x%x$") and type(e.t) == "number" then
      local mine = L.get(e.h)
      local stale = mine and mine.again == nil and e.again ~= nil and not e.snoozed   -- 这边说过了、那边还不知道
      local newer = not mine or e.t > mine.t or (e.t == mine.t and mine.again ~= nil and e.again == nil)
      if not stale and newer then
        set({ h = e.h, t = e.t, again = tonumber(e.again), snoozed = (e.snoozed == true or (mine and mine.snoozed)) or nil })
        changed = true
      end
    end
  end
  return changed
end

-- 交给扩展的整份（时刻都是整数）
function L.all()
  local out = {}
  for _, e in ipairs(load().entries) do
    out[#out + 1] = { h = e.h, t = math.floor(e.t), again = e.again and math.floor(e.again) or nil, snoozed = e.snoozed }
  end
  return out
end

-- 测试换一份存储时重读
function L.reset() data = nil end

return L

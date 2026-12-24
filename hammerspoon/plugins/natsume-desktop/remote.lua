-- The watchers that moved to the extension (the file `natsume/moved`; see hammerspoon/README.md). Hammerspoon
-- keeps what only it knows: the other reasons to be quiet, the settings, the calendar, the chat record, and its
-- own kept days. thin-shell.lua carries all of it over the control socket. This file has no hs calls of its own.
local R = {}

-- The kept days that the extension may write here, so that Hammerspoon can take over again.
R.MARKS = { greetDay = true, bedDay = true, sitDouble = true, teaDay = true, ["meal.lunch"] = true, ["meal.dinner"] = true }
R.MAX_EVENTS = 20
R.TITLE_CHARS, R.LOC_CHARS, R.LINE_CHARS = 40, 80, 100

local function clip(s, n)
  if type(s) ~= "string" or not utf8.len(s) then return nil end
  if utf8.len(s) <= n then return s end
  return s:sub(1, utf8.offset(s, n + 1) - 1)
end

-- The calendar events cut to what the lines need: not over for more than a day, the earliest first.
function R.events(items, now)
  local list = {}
  for _, it in ipairs(items or {}) do
    local start = tonumber(it.start)
    if start and start >= 0 and (tonumber(it["end"]) or start) > now - 86400 then
      list[#list + 1] = {
        start = start, ["end"] = tonumber(it["end"]), title = clip(it.title, R.TITLE_CHARS), loc = clip(it.loc, R.LOC_CHARS),
        allDay = it.allDay and true or nil, declined = it.declined and true or nil, link = it.link and true or nil,
      }
    end
  end
  table.sort(list, function(a, b) return a.start < b.start end)
  while #list > R.MAX_EVENTS do list[#list] = nil end
  return list
end

function R.new(D)
  local C, F, cfg = D.ctx, D.flags, D.cfg
  local self = {}

  local function busy(name, method)
    local s = C.use(name)
    return s ~= nil and s[method] ~= nil and s[method]() == true
  end

  function self.flags()
    local chatOpen = busy("chat", "visible")
    return {
      meeting = F.meeting == true, focus = F.focus == true, game = F.game == true, wechat = F.wechat == true,
      wechatNight = cfg.wechatNight ~= false, studying = F.studying == true, appQuiet = F.appQuiet == true, appMore = F.appMore == true,
      busy = F.launcherOpen == true or busy("listen", "busy") or busy("ask", "busy") or busy("natsume", "lifted") or chatOpen,
      chatOpen = chatOpen,
    }
  end

  function self.config()
    local lines = {}
    for k, v in pairs(cfg.lineOverrides or {}) do
      if type(k) == "string" and #k <= 64 and type(v) == "string" then lines[k] = clip(v, R.LINE_CHARS) end
    end
    local function number(v, default) return math.max(0, math.min(10000, tonumber(v) or default)) end
    return {
      greet = cfg.greet ~= false, backAfter = number(cfg.backAfter, 0), bedtime = clip(cfg.bedtime or "", 16) or "",
      sitMinutes = number(cfg.sitMinutes, 0), battery = cfg.battery ~= false, net = cfg.net ~= false, meal = cfg.meal ~= false,
      lunch = clip(cfg.lunch or "", 16) or "", dinner = clip(cfg.dinner or "", 16) or "", tea = cfg.tea ~= false,
      season = cfg.season ~= false, backFromOut = cfg.backFromOut ~= false, perHour = number(cfg.perHour, 3),
      speak = cfg.speak == true, speakGreet = cfg.speakGreet ~= false, waitTyping = cfg.waitTyping ~= false,
      lineOverrides = next(lines) and lines or nil,
    }
  end

  -- What the extension asks before a line: today's calendar, and for bedtime the day's numbers and WeChat.
  function self.facts(what, cb)
    local out = {}
    if what == "bed" then
      out.tally = D.tally and D.tally() or nil
      local wc = D.w and D.w.wechat
      out.wechatChat = (wc and wc.front() and cfg.wechat ~= false and cfg.wechatNight ~= false) and true or nil
    end
    local cal = C.use("calendar")
    if not (cal and cal.events) then return cb(out) end
    cal.events(function(items)
      local events = R.events(items, D.now())
      out.events = #events > 0 and events or nil
      cb(out)
    end)
  end

  -- The extension showed a line of this kind.
  function self.said(kind, text)
    D.gate:spent(kind, D.now())
    if D.holdNext then D.holdNext() end
    D.emit("said", kind)
    if kind == "greet" and D.followUpNow then D.followUpNow() end      -- the second bubble of the morning stays here
    if (kind == "meal" or kind == "outBack") and text then
      local chat = C.use("chat")
      if chat and chat.herLine then chat.herLine(text) end
    end
  end

  function self.mark(key, value)
    if R.MARKS[key] and type(value) == "string" and value:match("^%d%d%d%d%-%d%d%-%d%d$") then C.state(key, value) end
  end

  function self.nag(sit, meal) D.remoteNag = { sit = sit == true, meal = meal == true } end

  return self
end

return R

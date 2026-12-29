-- The watchers that moved to the extension (the file `natsume/moved`; see hammerspoon/README.md). Hammerspoon
-- keeps what only it knows: the other reasons to be quiet, the settings, the calendar, the chat record, and its
-- own kept days. thin-shell.lua carries all of it over the control socket. This file has no hs calls of its own.
local R = {}

-- The kept days that the extension may write here, so that Hammerspoon can take over again.
R.MARKS = { greetDay = true, bedDay = true, sitDouble = true, teaDay = true, ["meal.lunch"] = true, ["meal.dinner"] = true,
  lateNight = true, touchBed = true }
R.MAX_EVENTS = 20
R.MAX_APP_MODES = 100
-- The items of the second part. An extension that takes one of them knows the keys that came with them.
-- An older one refuses a command with a key that it does not know, so these are not sent to it.
R.LATER = { "game", "apps", "meeting", "volume", "screen", "focus", "music", "osu", "shell", "claude", "files", "osuday", "study", "tally", "wechat", "reminders", "calendar", "typing", "notice", "morning" }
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

  local function taken(item) return D.taken ~= nil and D.taken(item) == true end
  local function later()
    for _, item in ipairs(R.LATER) do if taken(item) then return true end end
    return false
  end

  local function busy(name, method)
    local s = C.use(name)
    return s ~= nil and s[method] ~= nil and s[method]() == true
  end

  function self.flags()
    local chatOpen = busy("chat", "visible")
    local flags = {
      meeting = F.meeting == true, focus = F.focus == true, game = F.game == true, wechat = F.wechat == true,
      wechatNight = cfg.wechatNight ~= false, studying = F.studying == true, appQuiet = F.appQuiet == true, appMore = F.appMore == true,
      busy = F.launcherOpen == true or busy("listen", "busy") or busy("ask", "busy") or busy("natsume", "lifted") or chatOpen,
      chatOpen = chatOpen,
    }
    if later() then flags.micSelf = D.micSelf ~= nil and D.micSelf() == true end
    -- 打字像卡住了：这边数按键时（typing 没归扩展），扩展只要这个结论
    if taken("notice") and not taken("typing") then flags.stuck = D.stuck ~= nil and D.stuck() == true end
    return flags
  end

  function self.config()
    local lines = {}
    for k, v in pairs(cfg.lineOverrides or {}) do
      if type(k) == "string" and #k <= 64 and type(v) == "string" then lines[k] = clip(v, R.LINE_CHARS) end
    end
    local function number(v, default) return math.max(0, math.min(10000, tonumber(v) or default)) end
    local config = {
      greet = cfg.greet ~= false, backAfter = number(cfg.backAfter, 0), bedtime = clip(cfg.bedtime or "", 16) or "",
      sitMinutes = number(cfg.sitMinutes, 0), battery = cfg.battery ~= false, net = cfg.net ~= false, meal = cfg.meal ~= false,
      lunch = clip(cfg.lunch or "", 16) or "", dinner = clip(cfg.dinner or "", 16) or "", tea = cfg.tea ~= false,
      season = cfg.season ~= false, backFromOut = cfg.backFromOut ~= false, perHour = number(cfg.perHour, 3),
      speak = cfg.speak == true, speakGreet = cfg.speakGreet ~= false, waitTyping = cfg.waitTyping ~= false,
      lineOverrides = next(lines) and lines or nil,
    }
    if later() then
      config.meeting, config.focus, config.perApp = cfg.meeting ~= false, cfg.focus ~= false, cfg.perApp ~= false
      config.volume, config.screen = cfg.volume ~= false, cfg.screen ~= false
      local ids, modes = {}, {}
      for id, mode in pairs(cfg.appModes or {}) do
        if type(id) == "string" and utf8.len(id) and #id <= 200 and (mode == "quiet" or mode == "normal" or mode == "more") then
          ids[#ids + 1] = id
        end
      end
      table.sort(ids)
      for i = 1, math.min(#ids, R.MAX_APP_MODES) do modes[ids[i]] = cfg.appModes[ids[i]] end
      config.appModes = next(modes) and modes or nil
    end
    -- An extension before it moved osu! refuses the key, so it goes only when that item is taken.
    if taken("osu") then config.osuMove = cfg.osuMove ~= false end
    if taken("shell") then config.shellSeconds = number(cfg.shellSeconds, 30) end
    if taken("claude") then config.claudeWait, config.claudeSeconds = cfg.claudeWait ~= false, number(cfg.claudeSeconds, 60) end
    if taken("files") then
      config.downloads, config.shots, config.osuMaps = cfg.downloads ~= false, cfg.shots ~= false, cfg.osuMaps ~= false
    end
    if taken("osuday") then config.osuSummary, config.osuWrist = cfg.osuSummary ~= false, number(cfg.osuWrist, 0) end
    if taken("study") then config.focusMode = cfg.focusMode ~= false end
    if taken("tally") then config.dayTally = cfg.dayTally ~= false end
    if taken("keys") then config.keys = cfg.keys ~= false end
    if taken("output") then config.devices = cfg.devices == true end
    if taken("wechat") then
      config.wechat, config.wechatQuiet, config.wechatCall = cfg.wechat ~= false, cfg.wechatQuiet ~= false, cfg.wechatCall ~= false
    end
    if taken("reminders") then
      local reminders = C.use("reminders")
      if reminders and reminders.config then config.reminderAlert = reminders.config.alert ~= false end
    end
    if taken("calendar") then config.eventLead = number(cfg.eventLead, 10) end
    if taken("morning") then config.overdue, config.days = cfg.overdue ~= false, cfg.days ~= false end
    if taken("notice") then
      config.notice = cfg.notice ~= false
      config.noticeLate, config.noticeErrors = number(cfg.noticeLate, 2), number(cfg.noticeErrors, 3)
    end
    if taken("typing") then config.noticeTyping = cfg.noticeTyping ~= false end
    return config
  end

  -- The states that the extension owns, as it last told them. nil: it is gone.
  local last
  function self.apply()
    if not last then return end
    local w = D.w or {}
    if taken("game") and last.game ~= nil and w.game then w.game.apply(last.game) end
    if taken("focus") and last.focus ~= nil and w.focus then w.focus.apply(last.focus) end
    if taken("apps") and last.appQuiet ~= nil and w.apps then w.apps.apply(last.appQuiet, last.appMore) end
    if taken("meeting") and last.meeting ~= nil and w.meeting then w.meeting.apply(last.meeting) end
    if taken("study") and last.studying ~= nil and w.study then w.study.apply(last.studying) end
    if taken("wechat") and last.wechat ~= nil and w.wechat then w.wechat.apply(last.wechat) end
    if taken("typing") and last.stuck ~= nil and w.notice then w.notice.stuckThere(last.stuck) end
  end
  function self.state(state)
    last = state
    self.apply()
  end

  -- What the extension asks before a line: today's calendar, and for bedtime the day's numbers and WeChat.
  function self.facts(what, cb, ask)
    local out = {}
    -- After osu!: the lines that are held here are sorted as for the summary, which the extension says.
    if what == "osu" then
      local osu = D.w and D.w.osu
      if osu and osu.sortFor then out = osu.sortFor(ask and ask.quit == true, ask and ask.wrist == true) end
      return cb(out)
    end
    if what == "bed" then
      out.tally = D.tally and D.tally() or nil
      local wc = D.w and D.w.wechat
      out.wechatChat = (wc and wc.front() and cfg.wechat ~= false and cfg.wechatNight ~= false) and true or nil
    end
    local cal = C.use("calendar")
    if not (cal and cal.events) then return cb(out) end
    -- Only the return line needs the previous list, including events that have ended.
    cal.events(function(items, err)
      if what == "bed" then
        if err or type(items) ~= "table" then return cb(out) end
        for _, item in ipairs(items) do
          if type(item) ~= "table" or type(item.start) ~= "number" or item.start < 0
            or (item["end"] ~= nil and (type(item["end"]) ~= "number" or item["end"] < item.start))
            or (item.allDay ~= nil and type(item.allDay) ~= "boolean")
            or (item.declined ~= nil and type(item.declined) ~= "boolean") then return cb(out) end
        end
        -- Older extensions reject unknown fields. Only confirm freshness when asked.
        if ask and ask.freshBed then out.freshBed = true end
      end
      local events = R.events(items, D.now())
      out.events = #events > 0 and events or nil
      cb(out)
    end, what == "greet" or what == "bed" or nil)
  end

  -- The extension showed a line of this kind.
  function self.said(kind, text)
    D.gate:spent(kind, D.now())
    if D.holdNext then D.holdNext() end
    D.emit("said", kind)
    -- The second bubble of the morning is said here, unless the extension has it (`morning`).
    if kind == "greet" and D.followUpNow and not taken("morning") then D.followUpNow() end
    if (kind == "meal" or kind == "outBack" or kind == "studyDone") and text then
      local chat = C.use("chat")
      if chat and chat.herLine then chat.herLine(text) end
    end
    local osu = D.w and D.w.osu
    if kind == "osuDone" and osu and osu.summed then osu.summed() end
  end

  function self.mark(key, value)
    if R.MARKS[key] and type(value) == "string" and value:match("^%d%d%d%d%-%d%d%-%d%d$") then C.state(key, value) end
  end

  -- The menu of the menu bar, when the extension draws it. `tray.lua` makes it, `menu.lua` runs a pick.
  function self.menu()
    if not taken("menu") then return nil end
    return D.trayMenu and D.trayMenu() or nil
  end
  function self.pick(id)
    if taken("menu") and D.menuPick then D.menuPick(id) end
  end

  function self.nag(sit, meal) D.remoteNag = { sit = sit == true, meal = meal == true } end

  -- A store of this side that the extension changed: the focus round, the log of osu!, the time at the Mac.
  local KEEPERS = { cursor = { "osuday", "osu" }, study = { "study", "study" }, use = { "tally", "tally" } }
  function self.keep(word, event)
    local who = KEEPERS[word]
    local w = who and taken(who[1]) and D.w and D.w[who[2]]
    if w and w.keep then w.keep(event) end
  end

  -- What only this side has: the card with buttons, the chat card, the question to the model.
  function self.request(what)
    local w = D.w or {}
    if what == "studyCard" and w.study then w.study.card()
    elseif what == "studyCardClose" and w.study then w.study.cardClose()
    elseif what == "chat" and w.study then w.study.chat()
    elseif what == "failAsk" and w.notice and w.notice.askFail then w.notice.askFail()
    end
  end

  return self
end

return R

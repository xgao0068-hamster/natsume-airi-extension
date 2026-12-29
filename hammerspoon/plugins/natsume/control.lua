-- The client of the control socket of the AIRI extension (`natsume.sock`).
--
-- It writes one JSON object per line, in the shapes of extension/shared/messages.ts
-- (`controlCommandSchema`). The extension rejects a line with any field it does not know, so this file
-- builds each line from a fixed list of fields and nothing else.
--
-- Nothing here blocks:
--   * The socket file is missing, or nothing answers on it (the extension is not running): the command is
--     dropped, quietly. The log gets one line for one time without the extension, not one for each command.
--   * Each command uses its own short connection. A connection that answers nothing is closed after
--     TIMEOUT seconds. A stale connection after a restart or a sleep can never block a later command.
--   * At most MAX_OPEN commands are on their way at once. More of them wait in a queue, in order: at most
--     MAX_QUEUE of them, and none longer than QUEUE_WAIT seconds. When the extension is not there, what waits
--     is dropped quietly.
--   * A command that the extension refused with `too-many` was not run. It is sent again, up to MAX_RETRIES
--     times, each time after a longer pause. A command that got no answer is not sent again: it may have run.
--   * Of the commands that say the whole of one thing (shown or hidden, one reason of `quiet`, the size, ...)
--     only the last one counts: it takes the place of one that waits, and an older one is not sent again.
--   * The log has the type of a command and the reason of a drop. It never has the text of a `say`.
--   * `probe` connects and writes nothing. It tells if the extension is there now. It is not one of the
--     MAX_OPEN, so a queue never holds it back.
--   * `listen` keeps one more connection open, the only one that stays: it subscribes, and the extension
--     writes a fixed word on it for each event (a tap on her head, a fall from a window). It is not one of
--     the MAX_OPEN. It never logs. An extension that does not know `subscribe` is not asked again until its
--     socket is new.
local C = {}

C.VERSION = 1
-- The limits are the ones of extension/shared/limits.ts.
C.TEXT_UNITS = 2000
C.NAME_UNITS = 64
C.LINE_BYTES = 16 * 1024
C.MIN_SCALE = 0.1
C.MAX_SCALE = 4
C.TIMEOUT = 2
C.MAX_OPEN = 8          -- well under `controlConnections` of extension/shared/limits.ts
C.MAX_QUEUE = 64
C.QUEUE_WAIT = 10
C.MAX_RETRIES = 5
C.RETRY_PAUSE = 0.2     -- seconds before the first retry; it doubles each time
C.REASONS = { meeting = true, dnd = true, game = true }
C.MAX_SPEAK_MS = 600000
-- The words of CONTROL_EVENTS in extension/shared/messages.ts. Another word does nothing.
C.EVENTS = { touch = true, fell = true, shake = true }
-- The words of VoiceEvent. They come with the id of the line, and `speaking` with the length of the sound.
C.VOICE_EVENTS = { speaking = true, spoke = true, silent = true }
C.MAX_HOLD_MS = 60000
C.MIN_TIMEOUT_S, C.MAX_TIMEOUT_S = 1, 60
-- The words of DeskEvent. They come with their fields, which need a JSON decoder (deps.decode).
C.DESK_EVENTS = { said = true, mark = true, ask = true, nag = true, state = true, pick = true, reminded = true, notify = true, choice = true, cursor = true, study = true, use = true, request = true }
-- The words of ListenEvent. They come with their fields too.
C.LISTEN_EVENTS = { listen = true, turn = true, react = true, command = true, reload = true }
-- The words of SettingsEvent. They come with their fields too.
C.SETTINGS_EVENTS = { ["local"] = true, panel = true, keys = true }
-- The flags of `desk`, all booleans.
C.DESK_FLAGS = { "meeting", "focus", "game", "wechat", "wechatNight", "studying", "appQuiet", "appMore", "busy", "chatOpen" }
C.MAX_CARD_MS = 3600000
C.DESK_EVENT_NAMES = { tea = true, ["sit-reset"] = true, ["meeting-test-on"] = true, ["meeting-test-off"] = true, ["study-begin"] = true, ["study-stop"] = true, ["study-more"] = true, ["study-rest"] = true, ["study-done"] = true, ["study-gone"] = true }

local ESCAPES = { ['"'] = '\\"', ["\\"] = "\\\\", ["\b"] = "\\b", ["\f"] = "\\f", ["\n"] = "\\n", ["\r"] = "\\r", ["\t"] = "\\t" }

local function quote(text)
  local escaped = text:gsub('[\0-\31"\\\127]', function(char)
    return ESCAPES[char] or string.format("\\u%04x", char:byte())
  end)
  return '"' .. escaped .. '"'
end

-- Cuts the text to at most `limit` UTF-16 units (the unit of the schema). Returns nil when the
-- text is not valid UTF-8: such a text is dropped, not sent.
local function limitText(text, limit)
  if type(text) ~= "string" or utf8.len(text) == nil then return nil end
  local used = 0
  for position, code in utf8.codes(text) do
    local width = code > 0xFFFF and 2 or 1
    if used + width > limit then return text:sub(1, position - 1) end
    used = used + width
  end
  return text
end

local function number(value)
  return (string.format("%.6g", value):gsub(",", "."))
end

local function finite(value)
  return math.type(value) ~= nil and value == value and value ~= math.huge and value ~= -math.huge
end

-- A value of `desk-config` or `desk-facts` as JSON. The keys go in order, so the same table gives the same line.
-- A table with a first item is a list; the callers leave an empty table out.
local function json(value)
  local kind = type(value)
  if kind == "boolean" then return tostring(value) end
  if kind == "string" then return utf8.len(value) and quote(value) or nil end
  if kind == "number" then
    if not finite(value) then return nil end
    return math.type(value) == "integer" and string.format("%d", value) or (string.format("%.3f", value):gsub(",", "."))
  end
  if kind ~= "table" then return nil end
  local parts = {}
  if value[1] ~= nil then
    for i, item in ipairs(value) do parts[i] = json(item); if not parts[i] then return nil end end
    return "[" .. table.concat(parts, ",") .. "]"
  end
  local keys = {}
  for k in pairs(value) do keys[#keys + 1] = k end
  table.sort(keys)
  for i, k in ipairs(keys) do
    local item = json(value[k])
    if type(k) ~= "string" or not item then return nil end
    parts[i] = quote(k) .. ":" .. item
  end
  return "{" .. table.concat(parts, ",") .. "}"
end

-- command -> line (without the end of line), or nil and the reason.
-- command: { type = "show" | "hide" | "home" } | { type = "size", scale } | { type = "say", text }
--          | { type = "react", name } | { type = "act", name } | { type = "quiet", on, reason }
--          | { type = "speak", durationMs }
--          | { type = "subscribe" } | { type = "moved" } | { type = "voice-stop" } | { type = "app-open-hold" }
--          | { type = "line", id, text, japanese } | { type = "voice-hold", durationMs }
--          | { type = "voice-config", engine, vary, timeoutS, sovitsRoot }
--          | { type = "voice-gate", muted, listening, meeting }
--          | { type = "choices", id, items, ttlMs } | { type = "choices-close", id }
--          | { type = "desk-reminded", entries } | { type = "events-auth", entity }
--          | { type = "settings-file", path, read } | { type = "setting-set", values, remove } | { type = "open-settings" }
--          | { type = "listen-files", vocabulary, private }
function C.encode(command)
  if type(command) ~= "table" then return nil, "invalid" end
  local kind = command.type
  local head = '{"v":' .. C.VERSION .. ',"type":' .. quote(tostring(kind))
  local line
  if kind == "show" or kind == "hide" or kind == "home" or kind == "subscribe" or kind == "moved"
    or kind == "voice-stop" or kind == "app-open-hold" or kind == "open-settings" then
    line = head .. "}"
  elseif kind == "settings-file" then
    local path, read = command.path, command.read
    if type(path) ~= "string" or not utf8.len(path) then return nil, "invalid" end
    line = head .. ',"path":' .. quote(path)
    if type(read) == "string" and read ~= path and utf8.len(read) then line = line .. ',"read":' .. quote(read) end
    line = line .. "}"
  elseif kind == "listen-files" then
    local vocabulary, private = command.vocabulary, command.private
    if type(vocabulary) ~= "string" or not utf8.len(vocabulary) then return nil, "invalid" end
    line = head .. ',"vocabulary":' .. quote(vocabulary)
    if type(private) == "string" and utf8.len(private) then line = line .. ',"private":' .. quote(private) end
    line = line .. "}"
  elseif kind == "setting-set" then
    local values = type(command.values) == "table" and json(command.values)
    if not values then return nil, "invalid" end
    line = head .. ',"values":' .. values
    if type(command.remove) == "table" and command.remove[1] ~= nil then
      local remove = json(command.remove)
      if not remove then return nil, "invalid" end
      line = line .. ',"remove":' .. remove
    end
    line = line .. "}"
  elseif kind == "line" then
    local text = limitText(command.text, C.TEXT_UNITS)
    local id = math.tointeger(command.id)
    if not text or text == "" or not id or id < 1 then return nil, "invalid" end
    line = head .. ',"id":' .. string.format("%d", id) .. ',"text":' .. quote(text)
    if command.japanese ~= nil then
      local japanese = limitText(command.japanese, C.TEXT_UNITS)
      if not japanese then return nil, "invalid" end
      line = line .. ',"japanese":' .. quote(japanese)
    end
    line = line .. "}"
  elseif kind == "voice-hold" then
    local ms = command.durationMs
    if not finite(ms) then return nil, "invalid" end
    ms = math.max(0, math.min(C.MAX_HOLD_MS, math.floor(ms + 0.5)))
    line = head .. ',"durationMs":' .. string.format("%d", ms) .. "}"
  elseif kind == "voice-config" then
    local timeout = command.timeoutS
    if (command.engine ~= "fish" and command.engine ~= "sovits") or type(command.vary) ~= "boolean" or not finite(timeout) then
      return nil, "invalid"
    end
    timeout = math.max(C.MIN_TIMEOUT_S, math.min(C.MAX_TIMEOUT_S, timeout))
    line = head .. ',"engine":' .. quote(command.engine) .. ',"vary":' .. tostring(command.vary) .. ',"timeoutS":' .. number(timeout)
    local root = command.sovitsRoot
    if type(root) == "string" and utf8.len(root) and #root <= 1024 then line = line .. ',"sovitsRoot":' .. quote(root) end
    line = line .. "}"
  elseif kind == "voice-gate" then
    if type(command.muted) ~= "boolean" or type(command.listening) ~= "boolean" or type(command.meeting) ~= "boolean" then
      return nil, "invalid"
    end
    line = head .. ',"muted":' .. tostring(command.muted) .. ',"listening":' .. tostring(command.listening)
      .. ',"meeting":' .. tostring(command.meeting) .. "}"
  elseif kind == "desk" then
    line = head
    for _, key in ipairs(C.DESK_FLAGS) do
      if type(command[key]) ~= "boolean" then return nil, "invalid" end
      line = line .. ',"' .. key .. '":' .. tostring(command[key])
    end
    -- Only an extension that has the second part knows this one, so it is left out unless it is given.
    if type(command.micSelf) == "boolean" then line = line .. ',"micSelf":' .. tostring(command.micSelf) end
    if type(command.stuck) == "boolean" then line = line .. ',"stuck":' .. tostring(command.stuck) end
    line = line .. "}"
  elseif kind == "desk-config" then
    local config = json(command.config)
    if type(command.config) ~= "table" or not config then return nil, "invalid" end
    line = head .. ',"config":' .. config .. "}"
  elseif kind == "desk-menu" then
    local menu = command.menu
    if type(menu) ~= "table" or type(menu.shown) ~= "boolean" or type(menu.icon) ~= "boolean" or type(menu.items) ~= "table" then
      return nil, "invalid"
    end
    -- An empty table would be written as an object.
    local items = #menu.items > 0 and json(menu.items) or "[]"
    local tip = limitText(menu.tip, C.NAME_UNITS)
    if not items or not tip then return nil, "invalid" end
    line = head .. ',"shown":' .. tostring(menu.shown) .. ',"items":' .. items .. ',"tip":' .. quote(tip)
      .. ',"icon":' .. tostring(menu.icon) .. "}"
  elseif kind == "desk-spent" then
    local k = command.kind
    if type(k) ~= "string" or not k:match("^%w+$") or #k > 32 then return nil, "invalid" end
    line = head .. ',"kind":' .. quote(k) .. "}"
  elseif kind == "desk-event" then
    if not C.DESK_EVENT_NAMES[command.name] then return nil, "invalid" end
    line = head .. ',"name":' .. quote(command.name)
    local minutes = math.tointeger(command.minutes)
    if minutes then line = line .. ',"minutes":' .. string.format("%d", math.max(0, math.min(10000, minutes))) end
    line = line .. "}"
  elseif kind == "desk-keep" then
    line = head
    for _, key in ipairs({ "cursor", "study", "use" }) do
      local value = command[key]
      if value ~= nil then
        local made = type(value) == "table" and json(value)
        if not made then return nil, "invalid" end
        line = line .. ',"' .. key .. '":' .. made
      end
    end
    line = line .. "}"
  elseif kind == "desk-facts" then
    local id = math.tointeger(command.id)
    if not id or id < 1 or type(command.facts) ~= "table" then return nil, "invalid" end
    line = head .. ',"id":' .. string.format("%d", id)
    for _, key in ipairs({ "events", "tally", "wechatChat", "missed", "bed", "freshBed" }) do
      local value = command.facts[key]
      if value ~= nil then
        local made = json(value)
        if not made then return nil, "invalid" end
        line = line .. ',"' .. key .. '":' .. made
      end
    end
    line = line .. "}"
  elseif kind == "choices" then
    local id, ms = math.tointeger(command.id), command.ttlMs
    local items = type(command.items) == "table" and #command.items > 0 and json(command.items)
    if not id or id < 1 or not items or not finite(ms) then return nil, "invalid" end
    ms = math.max(500, math.min(C.MAX_CARD_MS, math.floor(ms + 0.5)))
    line = head .. ',"id":' .. string.format("%d", id) .. ',"items":' .. items .. ',"ttlMs":' .. string.format("%d", ms) .. "}"
  elseif kind == "choices-close" then
    local id = math.tointeger(command.id)
    if not id or id < 1 then return nil, "invalid" end
    line = head .. ',"id":' .. string.format("%d", id) .. "}"
  elseif kind == "desk-reminded" then
    local entries = type(command.entries) == "table" and #command.entries > 0 and json(command.entries)
    if not entries then return nil, "invalid" end
    line = head .. ',"entries":' .. entries .. "}"
  elseif kind == "events-auth" then
    if command.entity ~= "reminders" and command.entity ~= "events" then return nil, "invalid" end
    line = head .. ',"entity":' .. quote(command.entity) .. "}"
  elseif kind == "size" then
    local scale = command.scale
    if math.type(scale) == nil or scale ~= scale or scale == math.huge or scale == -math.huge then return nil, "invalid" end
    scale = math.max(C.MIN_SCALE, math.min(C.MAX_SCALE, scale))
    line = head .. ',"scale":' .. number(scale) .. "}"
  elseif kind == "speak" then
    local ms = command.durationMs
    if math.type(ms) == nil or ms ~= ms or ms == math.huge or ms == -math.huge then return nil, "invalid" end
    ms = math.max(0, math.min(C.MAX_SPEAK_MS, math.floor(ms + 0.5)))
    line = head .. ',"durationMs":' .. string.format("%d", ms) .. "}"
  elseif kind == "say" then
    local text = limitText(command.text, C.TEXT_UNITS)
    if not text or text == "" then return nil, "invalid" end
    line = head .. ',"text":' .. quote(text) .. "}"
  elseif kind == "react" or kind == "act" then
    local name = limitText(command.name, C.NAME_UNITS)
    if not name or name == "" then return nil, "invalid" end
    line = head .. ',"name":' .. quote(name) .. "}"
  elseif kind == "quiet" then
    if type(command.on) ~= "boolean" then return nil, "invalid" end
    line = head .. ',"on":' .. tostring(command.on)
    if command.reason ~= nil and C.REASONS[command.reason] then line = line .. ',"reason":' .. quote(command.reason) end
    line = line .. "}"
  else
    return nil, "unknown-type"
  end
  if #line + 1 > C.LINE_BYTES then return nil, "too-large" end
  return line
end

-- The commands that say the whole of one thing -> the name of that thing. `quiet` has one for each reason.
local SLOTS = { show = "shown", hide = "shown", size = "size", speak = "speak", desk = "desk", ["desk-config"] = "desk-config",
  ["desk-menu"] = "desk-menu", ["voice-config"] = "voice-config", ["voice-gate"] = "voice-gate", ["settings-file"] = "settings-file",
  ["listen-files"] = "listen-files" }

local function slotOf(command)
  if command.type == "quiet" then return "quiet:" .. tostring(command.reason) end
  return SLOTS[command.type]
end

-- What a command says, by name: a later command that says the same name makes this part of it old.
local function namesOf(command)
  local names = {}
  if command.type == "setting-set" then
    for key in pairs(command.values) do names[#names + 1] = "set:" .. key end
    for _, key in ipairs(command.remove or {}) do names[#names + 1] = "set:" .. key end
  elseif command.type == "desk-keep" then
    for _, key in ipairs({ "cursor", "study", "use" }) do
      if command[key] ~= nil then names[#names + 1] = "keep:" .. key end
    end
  else
    names[1] = slotOf(command)
  end
  return names
end

-- The part of a command that no later one has said: the command itself, a smaller one, or nil.
-- latest: name -> the number of the last command that said it.
local function stillNew(command, seq, latest)
  local function new(name) return latest[name] == seq end
  if command.type == "setting-set" then
    local values, remove, left, cut = {}, {}, false, false
    for key, value in pairs(command.values) do
      if new("set:" .. key) then values[key], left = value, true else cut = true end
    end
    for _, key in ipairs(command.remove or {}) do
      if new("set:" .. key) then remove[#remove + 1], left = key, true else cut = true end
    end
    if not cut then return command end
    return left and { type = command.type, values = values, remove = remove } or nil
  end
  if command.type == "desk-keep" then
    local part, left, cut = { type = command.type }, false, false
    for _, key in ipairs({ "cursor", "study", "use" }) do
      if command[key] ~= nil then
        if new("keep:" .. key) then part[key], left = command[key], true else cut = true end
      end
    end
    if not cut then return command end
    return left and part or nil
  end
  local slot = slotOf(command)
  if slot and not new(slot) then return nil end
  return command
end

-- The reasons of a drop that mean that the extension is not there.
local OFFLINE = { ["not-running"] = true, ["no-socket"] = true, ["connect"] = true, ["no-answer"] = true }

-- deps:
--   path()                the path of the socket, or nil
--   exists(path)          true when the file is there
--   identity(path)        a value that changes when the file is made again (optional)
--   socket(callback)      makes an hs.socket (the callback gets the data that arrives), or nil
--   after(seconds, fn)    a one-shot timer; the client keeps the reference
--   log(text)             one line, no private text
function C.new(deps)
  -- unreachable: the file is there, but the last connection did not get through.
  local client = { open = 0, dropped = 0, unreachable = false }
  local alive = {}   -- the connections and their timers stay referenced until they are closed
  local queue = {}   -- the commands that wait for a free connection, the oldest first
  local pausing = {} -- the refused commands that wait to be sent again -> true
  local paused = 0   -- how many those are
  local seq, latest = 0, {}
  local told = false -- the log already has the line for this time without the extension

  local function drop(why, kind)
    client.dropped = client.dropped + 1
    if OFFLINE[why] or (why == "busy" and client.unreachable) then
      if told then return false end
      told = true
    end
    if deps.log then deps.log("control: dropped " .. tostring(kind) .. " (" .. why .. ")") end
    return false
  end

  local function socketPath()
    local path = deps.path()
    if type(path) ~= "string" or path == "" or not deps.exists(path) then return nil end
    return path
  end

  -- One short connection. connected(socket, close) runs when it gets through. lost() runs when it
  -- did not get through in TIMEOUT seconds. Returns true, or false and the reason.
  -- answered(ok, reason, answer), if given, is called one time: true when the extension took the line, false when it
  -- refused it, with the reason of its answer, or did not answer in TIMEOUT seconds. `answer` is its answer line.
  -- finished(), if given, is called after that: a place may be free now.
  -- `free`: the connection does not count for MAX_OPEN.
  local function connect(path, connected, lost, answered, finished, free)
    local entry = { closed = false, through = false }
    local function close()
      if entry.closed then return end
      entry.closed = true
      if entry.socket and not free then client.open = client.open - 1 end
      alive[entry] = nil
      if entry.timer then pcall(function() entry.timer:stop() end) end
      if entry.socket then pcall(function() entry.socket:disconnect() end) end
    end
    entry.close = close

    local told_ = false
    local function answer(ok, reason, text)
      if told_ or not answered then return end
      told_ = true
      answered(ok, reason, text)
    end
    local ok, made = pcall(deps.socket, function(data)          -- the answer line: the command is done
      if entry.closed then return end
      close()
      local text = type(data) == "string" and data or ""
      answer(text:find('"ok":true', 1, true) ~= nil, text:match('"reason":"([%a%-]+)"'), text)
      if finished then finished() end
    end)
    if not ok or not made then return false, "no-socket" end
    entry.socket = made
    if not free then client.open = client.open + 1 end
    alive[entry] = true
    entry.timer = deps.after(C.TIMEOUT, function()
      if entry.closed then return end
      close()
      if not entry.through then
        client.unreachable = true
        lost()
      end
      answer(false)
      if finished then finished() end
    end)
    local started = pcall(function()
      made:connect(path, function()
        if entry.closed then return end
        entry.through = true
        client.unreachable, told = false, false
        connected(made, close)
      end)
    end)
    if not started then close(); client.unreachable = true; return false, "connect" end
    return true
  end

  -- A job is one command of `send`: { command, line, seq, slot, tries, delivered, timer }.
  local function finish(job, ok, reason, answer)
    if job.delivered then job.delivered(ok, reason, answer) end
  end
  local function stopTimer(job)
    if job.timer then pcall(function() job.timer:stop() end) end
    job.timer = nil
  end
  local function fail(job, why)
    drop(why, job.command.type)
    finish(job, false)
  end

  -- The extension is not there: what waits is dropped, and none of it is sent again.
  local function flush()
    local all = queue
    for job in pairs(pausing) do all[#all + 1] = job end
    queue, pausing, paused = {}, {}, 0
    table.sort(all, function(a, b) return a.seq < b.seq end)
    for _, job in ipairs(all) do stopTimer(job); fail(job, "no-answer") end
  end

  local transmit, pump

  -- Puts the job into the queue. A job of the same slot gives up its place to it.
  local function enqueue(job, front)
    local function arm()
      job.timer = deps.after(C.QUEUE_WAIT, function()
        for i, other in ipairs(queue) do
          if other == job then table.remove(queue, i); stopTimer(job); return fail(job, "waited") end
        end
      end)
    end
    for i, old in ipairs(queue) do
      if job.slot and old.slot == job.slot then
        stopTimer(old)
        queue[i] = job
        arm()
        return finish(old, true)
      end
    end
    table.insert(queue, front and 1 or #queue + 1, job)
    arm()
  end

  local function full() return #queue + paused >= C.MAX_QUEUE end
  local function busy() return client.open >= C.MAX_OPEN or #queue > 0 end

  -- The extension refused the line, so it did not run it: it goes again after a pause.
  local function again(job)
    job.tries = job.tries + 1
    if job.tries > C.MAX_RETRIES then return fail(job, "too-many") end
    pausing[job], paused = true, paused + 1
    job.timer = deps.after(C.RETRY_PAUSE * 2 ^ (job.tries - 1), function()
      if not pausing[job] then return end
      pausing[job], paused = nil, paused - 1
      stopTimer(job)          -- also lets the owner of the timer forget it
      local rest = stillNew(job.command, job.seq, latest)
      if not rest then return finish(job, true) end          -- a later command said all of it
      if rest ~= job.command then job.command, job.line = rest, C.encode(rest) end
      if busy() then return enqueue(job, true) end
      local ok, why = transmit(job)
      if not ok then fail(job, why) end
    end)
  end

  function transmit(job)
    local path = socketPath()
    if not path then return false, "not-running" end
    return connect(path, function(socket)
      socket:write(job.line .. "\n")
      socket:read("\n")
    end, function()
      drop("no-answer", job.command.type)
      flush()
    end, function(ok, reason, answer)
      if reason == "too-many" then return again(job) end
      finish(job, ok, reason, answer)
    end, pump)
  end

  -- Sends what waits, as far as there is room.
  function pump()
    while queue[1] and client.open < C.MAX_OPEN do
      local job = table.remove(queue, 1)
      stopTimer(job)
      local ok, why = transmit(job)
      if not ok then fail(job, why) end
    end
  end

  -- command -> true when the line was handed to a connection or to the queue. delivered(ok) is then called one
  -- time (not after client.close()). When it returns false, delivered is not called.
  function client.send(command, delivered)
    local line, why = C.encode(command)
    if not line then return drop(why, command and command.type) end
    if not socketPath() then return drop("not-running", command.type) end
    local wait, slot = busy(), slotOf(command)
    if wait then
      local replaces = false
      for _, old in ipairs(queue) do replaces = replaces or (slot ~= nil and old.slot == slot) end
      if client.unreachable or (full() and not replaces) then return drop("busy", command.type) end
    end
    seq = seq + 1
    for _, name in ipairs(namesOf(command)) do latest[name] = seq end
    local job = { command = command, line = line, seq = seq, slot = slot, tries = 0, delivered = delivered }
    if wait then enqueue(job); return true end
    local ok, reason = transmit(job)
    if not ok then return drop(reason, command.type) end
    return true
  end

  -- True when the socket file is there and the last connection to it got through (or none was tried).
  function client.online()
    return socketPath() ~= nil and not client.unreachable
  end

  -- done(true) when a connection gets through, done(false) when the extension is not there.
  function client.probe(done)
    local path = socketPath()
    if not path then return done(false) end
    local ok = connect(path, function(_, close) close(); done(true) end, function() flush(); done(false) end, nil, nil, true)
    if not ok then done(false) end
  end

  -- Another value after the extension made the socket file again.
  function client.identity()
    local path = socketPath()
    if not path then return nil end
    return deps.identity and deps.identity(path) or path
  end

  -- The connection that listens, and the identity of a socket that refused it.
  local listener, refused

  function client.unlisten()
    local entry = listener
    if not entry then return end
    listener = nil
    if entry.timer then pcall(function() entry.timer:stop() end) end
    pcall(function() entry.socket:disconnect() end)
  end

  -- True while the extension has taken the subscription: only then do events arrive.
  function client.listening()
    return listener ~= nil and listener.accepted == true
  end

  -- Called again and again. It keeps one subscription: it makes a new one when there is none, when the
  -- connection is gone, or when the socket file is new. onEvent(word, id, ms) gets a word of C.EVENTS or of
  -- C.VOICE_EVENTS; id and ms are there for a voice event.
  function client.listen(onEvent)
    local path = socketPath()
    local identity = path and client.identity()
    if listener then
      if listener.identity == identity and (not listener.accepted or listener.socket:connected()) then return end
      client.unlisten()
    end
    if not identity or identity == refused then return end
    local entry = { identity = identity, accepted = false }
    local function read() pcall(function() entry.socket:read("\n") end) end
    local ok, made = pcall(deps.socket, function(data)
      if listener ~= entry or type(data) ~= "string" then return end
      if not entry.accepted then
        if data:find('"ok":true', 1, true) then
          entry.accepted = true
          if entry.timer then pcall(function() entry.timer:stop() end) end
          return read()
        end
        -- An extension without `subscribe`. One that only had no room is asked again at the next call.
        if data:find('"ok":false', 1, true) and not data:find('"reason":"too-many"', 1, true) then refused = identity end
        return client.unlisten()
      end
      read()
      local word = data:match('"event":"(%a+)"')
      if word and C.EVENTS[word] then pcall(onEvent, word)
      elseif word and (C.DESK_EVENTS[word] or C.SETTINGS_EVENTS[word] or C.LISTEN_EVENTS[word]) then
        local read_, event = pcall(deps.decode or function() end, data)
        if read_ and type(event) == "table" then pcall(onEvent, word, event) end
      elseif word and C.VOICE_EVENTS[word] then
        pcall(onEvent, word, math.tointeger(tonumber(data:match('"id":(%d+)'))), tonumber(data:match('"ms":(%d+)')))
      end
    end)
    if not ok or not made then return end
    entry.socket = made
    listener = entry
    entry.timer = deps.after(C.TIMEOUT, function()
      if listener == entry and not entry.accepted then client.unlisten() end
    end)
    local started = pcall(function()
      made:connect(path, function()
        if listener ~= entry then return end
        made:write(C.encode({ type = "subscribe" }) .. "\n")
        read()
      end)
    end)
    if not started then client.unlisten() end
  end

  function client.close()
    client.unlisten()
    for _, job in ipairs(queue) do stopTimer(job) end
    for job in pairs(pausing) do stopTimer(job) end
    queue, pausing, paused = {}, {}, 0
    for entry in pairs(alive) do entry.close() end
  end

  for _, kind in ipairs({ "show", "hide", "home" }) do
    client[kind] = function() return client.send({ type = kind }) end
  end
  function client.size(scale) return client.send({ type = "size", scale = scale }) end
  function client.say(text, delivered) return client.send({ type = "say", text = text }, delivered) end
  function client.react(name) return client.send({ type = "react", name = name }) end
  function client.speak(durationMs) return client.send({ type = "speak", durationMs = durationMs }) end

  -- The socket that refused `act`: an extension that is older than this adapter.
  local noAct
  -- name: a name of ACT_NAMES in extension/shared/performances.ts. legacy: the name for `react` that an
  -- older extension knows, or nil. It gets that one in place of `act`, so she still changes her face.
  function client.act(name, legacy)
    local identity = client.identity()
    if identity and identity == noAct then
      if legacy then return client.react(legacy) end
      return false
    end
    return client.send({ type = "act", name = name }, function(ok, reason)
      if ok or reason ~= "invalid" then return end
      noAct = identity
      if legacy then client.react(legacy) end
    end)
  end
  function client.quiet(on, reason) return client.send({ type = "quiet", on = on, reason = reason }) end
  function client.line(id, text, japanese, delivered)
    return client.send({ type = "line", id = id, text = text, japanese = japanese }, delivered)
  end
  function client.voiceStop() return client.send({ type = "voice-stop" }) end
  function client.voiceHold(durationMs) return client.send({ type = "voice-hold", durationMs = durationMs }) end
  function client.voiceConfig(config)
    return client.send({ type = "voice-config", engine = config.engine, vary = config.vary, timeoutS = config.timeoutS, sovitsRoot = config.sovitsRoot })
  end
  function client.voiceGate(gate)
    return client.send({ type = "voice-gate", muted = gate.muted, listening = gate.listening, meeting = gate.meeting })
  end
  function client.appHold() return client.send({ type = "app-open-hold" }) end
  function client.settingsFile(file, read) return client.send({ type = "settings-file", path = file, read = read }) end
  function client.settingSet(values, remove, delivered)
    return client.send({ type = "setting-set", values = values, remove = remove }, delivered)
  end
  function client.openSettings() return client.send({ type = "open-settings" }) end
  function client.listenFiles(vocabulary, private)
    return client.send({ type = "listen-files", vocabulary = vocabulary, private = private })
  end
  local function deskCommand(flags)
    local command = { type = "desk" }
    for _, key in ipairs(C.DESK_FLAGS) do command[key] = flags[key] end
    command.micSelf = flags.micSelf
    command.stuck = flags.stuck
    return command
  end
  -- The line that `desk` would send, to tell whether something changed.
  function client.encodeDesk(flags) return C.encode(deskCommand(flags)) end
  function client.desk(flags) return client.send(deskCommand(flags)) end
  -- The line that `deskConfig` would send, to tell whether something changed.
  function client.encodeConfig(config) return C.encode({ type = "desk-config", config = config }) end
  function client.deskConfig(config) return client.send({ type = "desk-config", config = config }) end
  function client.encodeMenu(menu) return C.encode({ type = "desk-menu", menu = menu }) end
  function client.deskMenu(menu) return client.send({ type = "desk-menu", menu = menu }) end
  function client.deskSpent(kind) return client.send({ type = "desk-spent", kind = kind }) end
  function client.deskEvent(name, minutes) return client.send({ type = "desk-event", name = name, minutes = minutes }) end
  function client.deskKeep(keep) return client.send({ type = "desk-keep", cursor = keep.cursor, study = keep.study, use = keep.use }) end
  function client.deskFacts(id, facts) return client.send({ type = "desk-facts", id = id, facts = facts }) end
  -- done(ok, reason) is called when the extension answered, such as when she may not be clicked now.
  function client.choices(id, items, ttlMs, done) return client.send({ type = "choices", id = id, items = items, ttlMs = ttlMs }, done) end
  function client.choicesClose(id) return client.send({ type = "choices-close", id = id }) end
  function client.deskReminded(entries) return client.send({ type = "desk-reminded", entries = entries }) end
  function client.eventsAuth(entity) return client.send({ type = "events-auth", entity = entity }) end
  -- The socket of an extension that does not know `moved`: it is not asked again.
  local noMoved
  -- done(set) with what the extension says it took over, such as { voice = true }. An extension that does not
  -- know the question took nothing. It is not called when there is no answer.
  function client.moved(done)
    local identity = client.identity()
    if identity and identity == noMoved then done({}); return true end
    return client.send({ type = "moved" }, function(ok, reason, answer)
      local set = {}
      if ok then
        for item in (answer:match('"moved":%[([^%]]*)%]') or ""):gmatch('"([%a%-]+)"') do set[item] = true end
      elseif not reason then return
      elseif reason == "invalid" then noMoved = identity end
      done(set)
    end)
  end

  return client
end

return C

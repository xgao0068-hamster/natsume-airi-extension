-- 扩展控制口的客户端：plugins/natsume/control.lua。
-- 行的格式用 test/fixtures/control-lines.json，同一份由扩展那边的 hammerspoon-contract.test.ts 逐行过 controlCommandSchema。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok, has, same = T.it, T.eq, T.ok, T.has, T.same
local C = require("plugins.natsume.control")

local fixture = hs.json.decode(T.read(T.root .. "/test/fixtures/control-lines.json"))

-- 假的套接字：连上、写、读、断开都记下来，要答案时自己调 answer。
local function world(opts)
  opts = opts or {}
  local w = { sockets = {}, timers = {}, logs = {}, present = opts.present ~= false }
  w.client = C.new({
    decode = opts.decode,
    path = function() return opts.path == nil and "/tmp/natsume.sock" or opts.path end,
    exists = function() return w.present end,
    socket = function(callback)
      if opts.noSocket then return nil end
      local s = { written = {}, reads = {}, disconnected = false, callback = callback }
      function s:connect(path, done) s.path = path; s.connectDone = done end
      function s:write(data) s.written[#s.written + 1] = data end
      function s:read(delim) s.reads[#s.reads + 1] = delim end
      function s:disconnect() s.disconnected = true end
      w.sockets[#w.sockets + 1] = s
      return s
    end,
    after = function(seconds, fn)
      local t = { seconds = seconds, fn = fn, stopped = false }
      function t:stop() t.stopped = true end
      w.timers[#w.timers + 1] = t
      return t
    end,
    log = function(text) w.logs[#w.logs + 1] = text end,
  })
  return w
end

T.section("encode：每一行都是扩展认的那几种")

for _, case in ipairs(fixture.lines) do
  it("行：" .. case.label, function()
    eq(C.encode(case.command), case.line)
  end)
end

for _, case in ipairs(fixture.rejects) do
  it("丢掉：" .. case.label, function()
    local line = C.encode(case.command)
    eq(line, nil)
  end)
end

it("say 超过 2000 个 UTF-16 单位：在字符边界上截断", function()
  local line = C.encode({ type = "say", text = string.rep("字", 2500) })
  local text = hs.json.decode(line).text
  eq(utf8.len(text), 2000)
  local astral = C.encode({ type = "say", text = string.rep("\u{1F600}", 1500) })   -- 一个占两个单位：最多 1000 个
  eq(utf8.len(hs.json.decode(astral).text), 1000)
end)

it("say 不是合法 UTF-8：丢掉，不发半截", function()
  eq(C.encode({ type = "say", text = "a\xffb" }), nil)
end)

it("一行不超过 16 KB（最坏情况：2000 个要转义的控制字符）", function()
  local line = C.encode({ type = "say", text = string.rep("\1", 2000) })
  ok(line and #line + 1 <= C.LINE_BYTES, "行太长")
end)

it("只有清单上的字段：没有别的东西能夹带", function()
  local line = C.encode({ type = "say", text = "x", title = "窗口标题", clipboard = "剪贴板", app = "应用" })
  eq(line, '{"v":1,"type":"say","text":"x"}')
end)

T.section("send：不等、不卡")

it("扩展没在跑（套接字文件不在）：安静丢掉，不建连接", function()
  local w = world({ present = false })
  eq(w.client.say("你好"), false)
  eq(#w.sockets, 0)
  eq(w.client.open, 0)
end)

it("没有路径：丢掉", function()
  local w = world({ path = "" })
  eq(w.client.show(), false)
  eq(#w.sockets, 0)
end)

it("在跑：连上以后写一行带换行的，再等一行答复", function()
  local w = world()
  eq(w.client.say("你好"), true)
  local s = w.sockets[1]
  eq(s.path, "/tmp/natsume.sock")
  eq(#s.written, 0, "连上以前不写")
  s.connectDone()
  eq(s.written[1], '{"v":1,"type":"say","text":"你好"}\n')
  eq(s.reads[1], "\n")
  eq(w.client.open, 1)
  s.callback('{"v":1,"ok":true}\n')
  ok(s.disconnected, "答复到了就断开")
  eq(w.client.open, 0)
  ok(w.timers[1].stopped, "计时器也停了")
end)

it("答复一直不来：到点断开，不留着（睡眠、崩溃、重启后的旧连接）", function()
  local w = world()
  w.client.hide()
  eq(w.timers[1].seconds, C.TIMEOUT)
  w.timers[1].fn()
  ok(w.sockets[1].disconnected)
  eq(w.client.open, 0)
  w.sockets[1].connectDone()   -- 断开以后才到的连上回调：什么也不写
  eq(#w.sockets[1].written, 0)
end)

it("同时最多 MAX_OPEN 个连接，再来的排队；有一个关了就补上", function()
  local w = world()
  for _ = 1, C.MAX_OPEN do eq(w.client.home(), true) end
  eq(w.client.home(), true)
  eq(#w.sockets, C.MAX_OPEN)
  w.sockets[1].connectDone()
  w.sockets[1].callback('{"v":1,"ok":true}\n')
  eq(#w.sockets, C.MAX_OPEN + 1)
  eq(w.client.open, C.MAX_OPEN)
end)

it("建不出套接字：丢掉，计数不漏", function()
  local w = world({ noSocket = true })
  eq(w.client.show(), false)
  eq(w.client.open, 0)
end)

it("close 把还开着的都断开", function()
  local w = world()
  w.client.show(); w.client.hide()
  w.client.close()
  ok(w.sockets[1].disconnected and w.sockets[2].disconnected)
  eq(w.client.open, 0)
end)

it("扩展没在跑时丢掉的命令不逐条记：一段离线只记一行，只有类型和原因，没有 say 的文字", function()
  local w = world({ present = false })
  w.client.say("机密的一句话")
  w.client.say("机密的第二句"); w.client.show()
  eq(#w.logs, 1)
  has(w.logs[1], "say")
  has(w.logs[1], "not-running")
  ok(not w.logs[1]:find("机密", 1, true), "日志里不该有文字")
  eq(w.client.dropped, 3, "丢掉的照样数着")
end)

it("连上过一次以后再离线：再记一行", function()
  local w = world({ present = false })
  w.client.show(); w.client.show()
  w.present = true
  w.client.show()
  w.sockets[1].connectDone()
  w.sockets[1].callback('{"v":1,"ok":true}\n')
  w.present = false
  w.client.hide(); w.client.hide()
  eq(#w.logs, 2)
  has(w.logs[2], "hide")
end)

it("格式不对的命令不算离线：照样每条记", function()
  local w = world({ present = false })
  w.client.show()
  w.client.say(""); w.client.say("")
  eq(#w.logs, 3)
end)

T.section("排队和重试：交接时一下子来很多条（PRO-1338）")

local OK = '{"v":1,"ok":true}\n'
local FULL = '{"v":1,"ok":false,"reason":"too-many"}\n'

-- 从第 from 个连接起挨个连上、答应，补发出来的也一起答；返回写出去的行。
local function drain(w, from)
  local lines, i = {}, from or 1
  while w.sockets[i] do
    local s = w.sockets[i]
    if not s.disconnected then
      s.connectDone()
      lines[#lines + 1] = s.written[1] and s.written[1]:gsub("\n$", "")
      ok(w.client.open <= C.MAX_OPEN, "同时的连接超了")
      s.callback(OK)
    end
    i = i + 1
  end
  return lines
end

local function refuse(w, index)
  w.sockets[index].connectDone()
  w.sockets[index].callback(FULL)
end

-- 到点：只走这么长的、还没停的计时器
local function fire(w, seconds)
  local n = #w.timers
  for i = 1, n do
    local t = w.timers[i]
    if t.seconds == seconds and not t.stopped then t.stopped = true; t.fn() end
  end
end

local function fillUp(w)
  for _ = 1, C.MAX_OPEN do w.client.home() end
end

it("同时 40 条：全部按先后送到，每条的回调各一次", function()
  local w, got, want = world(), {}, {}
  for i = 1, 40 do
    eq(w.client.say("第" .. i, function(ok_) got[#got + 1] = ok_ and i end), true)
    want[i] = '{"v":1,"type":"say","text":"第' .. i .. '"}'
  end
  same(drain(w), want)
  eq(#got, 40); eq(got[40], 40)
  eq(w.client.open, 0)
  eq(#w.logs, 0)
end)

it("排队里说整件事的命令只留最后一次；增量的一条不少", function()
  local w = world()
  fillUp(w)
  w.client.quiet(true, "dnd"); w.client.size(1); w.client.quiet(true, "game")
  w.client.settingSet({ a = 1 }, {}); w.client.hide()
  w.client.quiet(false, "dnd"); w.client.size(2); w.client.show()
  w.client.settingSet({ b = 2 }, {})
  local lines = drain(w)
  local rest = {}
  for i = C.MAX_OPEN + 1, #lines do rest[#rest + 1] = lines[i] end
  same(rest, {
    '{"v":1,"type":"quiet","on":false,"reason":"dnd"}', '{"v":1,"type":"size","scale":2}',
    '{"v":1,"type":"quiet","on":true,"reason":"game"}', '{"v":1,"type":"setting-set","values":{"a":1}}',
    '{"v":1,"type":"show"}', '{"v":1,"type":"setting-set","values":{"b":2}}',
  })
end)

it("被拒（too-many）：过一会重发，收下了回调给一次 true", function()
  local w, got = world(), {}
  w.client.say("到点了", function(ok_) got[#got + 1] = ok_ end)
  refuse(w, 1)
  eq(#got, 0); eq(#w.sockets, 1); eq(w.client.open, 0)
  fire(w, C.RETRY_PAUSE)
  same(drain(w, 2), { '{"v":1,"type":"say","text":"到点了"}' })
  same(got, { true })
  eq(#w.logs, 0)
end)

it("一直被拒：停顿加倍，试够次数就丢掉、记一行", function()
  local w, got = world(), {}
  w.client.say("到点了", function(ok_) got[#got + 1] = ok_ end)
  for i = 1, C.MAX_RETRIES do
    refuse(w, i)
    fire(w, C.RETRY_PAUSE * 2 ^ (i - 1))
  end
  refuse(w, C.MAX_RETRIES + 1)
  eq(#w.sockets, C.MAX_RETRIES + 1)
  same(got, { false })
  eq(#w.logs, 1); has(w.logs[1], "too-many")
end)

it("重发以最后一次为准：后面已经说过的不再发，改设置只发还作数的那几项", function()
  local w, got = world(), {}
  w.client.hide()
  w.client.settingSet({ x = 1, y = 1 }, {}, function(ok_) got[#got + 1] = ok_ end)
  refuse(w, 1); refuse(w, 2)
  w.client.show()
  w.client.settingSet({ x = 2 }, {})
  drain(w, 3)
  fire(w, C.RETRY_PAUSE)
  same(drain(w, 5), { '{"v":1,"type":"setting-set","values":{"y":1}}' })
  same(got, { true })
end)

it("扩展不回话：排队有上限和时限，不越积越多", function()
  local w, got = world(), {}
  local taken = 0
  for i = 1, 200 do
    if w.client.say("第" .. i, function(ok_) got[#got + 1] = ok_ end) then taken = taken + 1 end
  end
  eq(taken, C.MAX_OPEN + C.MAX_QUEUE)
  eq(#w.sockets, C.MAX_OPEN)
  for i = 1, C.MAX_OPEN do w.sockets[i].connectDone() end   -- 连得上、不答复
  fire(w, C.QUEUE_WAIT)
  eq(#got, C.MAX_QUEUE, "排队超时的回 false")
  fire(w, C.TIMEOUT)
  eq(#got, taken)
  eq(#w.sockets, C.MAX_OPEN, "超时丢掉的不再发")
  eq(w.client.open, 0)
end)

it("AIRI 不在（连不上）：排着的和等重发的都丢掉，不重试，只记一行", function()
  local w, got = world(), {}
  local function done(ok_) got[#got + 1] = ok_ end
  w.client.say("拒", done)
  refuse(w, 1)
  for _ = 1, C.MAX_OPEN + 3 do w.client.say("排", done) end
  fire(w, C.TIMEOUT)
  eq(#w.sockets, C.MAX_OPEN + 1)
  eq(#got, C.MAX_OPEN + 4)
  eq(w.client.open, 0)
  fire(w, C.RETRY_PAUSE); fire(w, C.QUEUE_WAIT)
  eq(#w.sockets, C.MAX_OPEN + 1)
  eq(#w.logs, 1); has(w.logs[1], "no-answer")
end)

it("排着的时候套接字文件没了：安静丢掉", function()
  local w = world()
  fillUp(w)
  w.client.say("一"); w.client.say("二")
  w.present = false
  w.sockets[1].connectDone()
  w.sockets[1].callback(OK)
  eq(#w.sockets, C.MAX_OPEN)
  eq(#w.logs, 1); has(w.logs[1], "not-running")
end)

it("名额占满时 probe 照样问得到", function()
  local w, up = world(), nil
  fillUp(w)
  w.client.say("排着")
  w.client.probe(function(v) up = v end)
  w.sockets[#w.sockets].connectDone()
  eq(up, true)
  eq(w.client.open, C.MAX_OPEN)
end)

it("订阅被拒（too-many）：下一次再订", function()
  local w = world()
  w.client.listen(function() end)
  refuse(w, 1)
  w.client.listen(function() end)
  eq(#w.sockets, 2)
end)

it("close 之后：排着的、等重发的都不发，也不调回调", function()
  local w, got = world(), {}
  local function done(ok_) got[#got + 1] = ok_ end
  w.client.say("拒", done)
  refuse(w, 1)
  for _ = 1, C.MAX_OPEN + 1 do w.client.say("排", done) end
  w.client.close()
  for _, t in ipairs(w.timers) do ok(t.stopped, "计时器都停了") end
  eq(#w.sockets, C.MAX_OPEN + 1)
  eq(#got, 0)
  eq(w.client.open, 0)
end)

T.section("online 和 probe：扩展在不在")

it("套接字文件不在：online 为假，probe 马上说不在，不建连接", function()
  local w = world({ present = false })
  eq(w.client.online(), false)
  local up
  w.client.probe(function(v) up = v end)
  eq(up, false)
  eq(#w.sockets, 0)
end)

it("probe 只连一下：什么也不写，连上就断开", function()
  local w = world()
  local up
  w.client.probe(function(v) up = v end)
  eq(up, nil, "还没连上")
  w.sockets[1].connectDone()
  eq(up, true)
  eq(#w.sockets[1].written, 0)
  ok(w.sockets[1].disconnected)
  eq(w.client.open, 0)
  eq(w.client.online(), true)
end)

it("文件还在但没人接（扩展崩了）：probe 超时后 online 为假，不记日志；再连上又为真", function()
  local w = world()
  local up
  w.client.probe(function(v) up = v end)
  w.timers[1].fn()
  eq(up, false)
  eq(w.client.online(), false)
  eq(#w.logs, 0)
  w.client.probe(function(v) up = v end)
  w.sockets[2].connectDone()
  eq(up, true)
  eq(w.client.online(), true)
end)

it("发出去的命令没人接：记一行 no-answer，之后同样的不再记", function()
  local w = world()
  w.client.say("一")
  w.timers[1].fn()
  w.client.say("二")
  w.timers[2].fn()
  eq(#w.logs, 1)
  has(w.logs[1], "no-answer")
  eq(w.client.online(), false)
end)

T.section("say 的送达回调：扩展收下了才算")

local function delivery(opts)
  local w = world(opts)
  local got = {}
  w.client.say("到点了", function(ok_) got[#got + 1] = ok_ end)
  return w, got
end

it("答复 ok：true，只一次", function()
  local w, got = delivery()
  local s = w.sockets[1]
  s.connectDone()
  eq(#got, 0, "写出去还不算")
  s.callback('{"v":1,"ok":true}\n')
  s.callback('{"v":1,"ok":true}\n')
  w.timers[1].fn()
  eq(#got, 1); eq(got[1], true)
end)

it("扩展拒收（not-ready）：false", function()
  local w, got = delivery()
  w.sockets[1].connectDone()
  w.sockets[1].callback('{"v":1,"ok":false,"reason":"not-ready"}\n')
  eq(#got, 1); eq(got[1], false)
end)

it("连上了没答复、连不上：超时给 false", function()
  local w, got = delivery()
  w.sockets[1].connectDone()
  w.timers[1].fn()
  eq(#got, 1); eq(got[1], false)
  local w2, got2 = delivery()
  w2.timers[1].fn()
  eq(#got2, 1); eq(got2[1], false)
end)

it("扩展没在跑：返回 false，不调回调", function()
  local w = world({ present = false })
  local called = false
  eq(w.client.say("到点了", function() called = true end), false)
  eq(called, false)
end)

T.section("act：做一个动作（PRO-1159）")

local function answerAct(w, index, reason)
  w.sockets[index].connectDone()
  w.sockets[index].callback(reason and ('{"v":1,"ok":false,"reason":"' .. reason .. '"}\n') or '{"v":1,"ok":true}\n')
end

it("扩展收了：只发一条 act", function()
  local w = world()
  eq(w.client.act("success", "smile"), true)
  answerAct(w, 1)
  eq(#w.sockets, 1)
  same(w.sockets[1].written, { '{"v":1,"type":"act","name":"success"}\n' })
end)

it("旧扩展不认 act（invalid）：补一条 react；同一个套接字之后直接发 react", function()
  local w = world()
  w.client.act("success", "smile")
  answerAct(w, 1, "invalid")
  eq(#w.sockets, 2)
  w.sockets[2].connectDone()
  same(w.sockets[2].written, { '{"v":1,"type":"react","name":"smile"}\n' })
  w.client.act("failure", "sad")
  w.sockets[3].connectDone()
  same(w.sockets[3].written, { '{"v":1,"type":"react","name":"sad"}\n' })
  eq(w.client.act("copied"), false, "旧扩展没有的反应：什么也不发")
  eq(#w.sockets, 3)
end)

it("只是还没准备好（not-ready）：不换成 react", function()
  local w = world()
  w.client.act("success", "smile")
  answerAct(w, 1, "not-ready")
  eq(#w.sockets, 1)
end)

T.section("listen：订阅扩展的事件（PRO-1144）")

local SUBSCRIBE = '{"v":1,"type":"subscribe"}\n'

local function listening()
  local w = world()
  w.events = {}
  w.listen = function() w.client.listen(function(word) w.events[#w.events + 1] = word end) end
  w.listen()
  local s = w.sockets[1]
  s.alive = true
  function s:connected() return s.alive end
  return w, s
end

it("订阅成功后停掉超时计时器，按事件词回调；不认识的词不理", function()
  local w, s = listening()
  s.connectDone()
  same(s.written, { SUBSCRIBE })
  s.callback('{"v":1,"ok":true}\n')
  eq(w.timers[1].stopped, true)
  s.callback('{"v":1,"event":"touch"}\n')
  s.callback('{"v":1,"event":"quit"}\n')
  s.callback('{"v":1,"event":"shake"}\n')
  same(w.events, { "touch", "shake" })
  eq(#s.reads, 5, "每收到一行接着读")
  eq(w.client.open, 0, "不占命令的连接名额")
  w.listen()
  eq(#w.sockets, 1, "连着就不重连")
end)

it("断了、套接字换了新的：重连；不记日志", function()
  local w, s = listening()
  s.connectDone()
  s.callback('{"v":1,"ok":true}\n')
  s.alive = false
  w.listen()
  eq(#w.sockets, 2)
  eq(s.disconnected, true)
  w.timers[2].fn()
  eq(w.sockets[2].disconnected, true, "没答复就放掉")
  w.listen()
  eq(#w.sockets, 3)
  eq(#w.logs, 0)
end)

it("旧扩展不认 subscribe：同一个套接字不再问", function()
  local w, s = listening()
  s.connectDone()
  s.callback('{"v":1,"ok":false,"reason":"invalid"}\n')
  eq(s.disconnected, true)
  w.listen()
  w.listen()
  eq(#w.sockets, 1)
  eq(#w.logs, 0)
end)

it("扩展没在跑：不建连接；close 断掉订阅", function()
  local w = world({ present = false })
  w.client.listen(function() end)
  eq(#w.sockets, 0)
  local w2, s = listening()
  w2.client.close()
  eq(s.disconnected, true)
end)

it("旧扩展拒收 speak：不报错，不记日志", function()
  local w = world()
  eq(w.client.speak(1500), true)
  w.sockets[1].connectDone()
  w.sockets[1].callback('{"v":1,"ok":false,"reason":"invalid"}\n')
  eq(w.client.open, 0)
  eq(#w.logs, 0)
end)

it("订阅到的听你说话那几句带着字段交过去（PRO-1331）", function()
  local w = world({ decode = hs.json.decode })
  local got = {}
  w.client.listen(function(word, event) got[#got + 1] = { word, event } end)
  local s = w.sockets[1]
  s.connectDone()
  s.callback('{"v":1,"ok":true}\n')
  s.callback('{"v":1,"event":"listen","busy":true,"mic":true,"phase":"listen"}\n')
  s.callback('{"v":1,"event":"turn","name":"listen_start"}\n')
  s.callback('{"v":1,"event":"react","kind":"success"}\n')
  s.callback('{"v":1,"event":"command","command":"weather"}\n')
  s.callback('{"v":1,"event":"reload"}\n')
  eq(#got, 5)
  eq(got[1][1], "listen"); eq(got[1][2].busy, true); eq(got[4][2].command, "weather"); eq(got[5][1], "reload")
end)

it("moved：回的清单变成集合；不认识这句的旧扩展算什么都没接管；没回话不调", function()
  local function ask(answer)
    local w = world()
    local got
    w.client.moved(function(set) got = set end)
    w.sockets[1].connectDone()
    if answer then w.sockets[1].callback(answer) else w.timers[1].fn() end
    return got
  end
  same(ask('{"v":1,"ok":true,"moved":["voice","app-open"]}\n'), { voice = true, ["app-open"] = true })
  same(ask('{"v":1,"ok":true,"moved":[]}\n'), {})
  same(ask('{"v":1,"ok":false,"reason":"invalid"}\n'), {})
  eq(ask(nil), nil)
end)

it("订阅到的声音事件带着句子的编号和时长", function()
  local w = world()
  local got = {}
  w.client.listen(function(word, id, ms) got[#got + 1] = { word, id, ms } end)
  local s = w.sockets[1]
  s.connectDone()
  eq(w.client.listening(), false)
  s.callback('{"v":1,"ok":true}\n')
  eq(w.client.listening(), true)
  s.callback('{"v":1,"event":"speaking","id":3,"ms":1200}\n')
  s.callback('{"v":1,"event":"silent","id":4}\n')
  same(got, { { "speaking", 3, 1200 }, { "silent", 4 } })
end)

T.section("状态观察的那几句（PRO-1251）")

it("订阅到的 said / mark / ask / nag / state 带着字段交过去；解不开的不理", function()
  local w = world({ decode = hs.json.decode })
  local got = {}
  w.client.listen(function(word, event) got[#got + 1] = { word, event } end)
  local s = w.sockets[1]
  s.connectDone()
  s.callback('{"v":1,"ok":true}\n')
  s.callback('{"v":1,"event":"said","kind":"meal","text":"……午饭呢？"}\n')
  s.callback('{"v":1,"event":"mark","key":"greetDay","value":"2026-11-02"}\n')
  s.callback('{"v":1,"event":"ask","id":7,"what":"bed"}\n')
  s.callback('{"v":1,"event":"nag","sit":true,"meal":false}\n')
  s.callback('{"v":1,"event":"state","meeting":true,"focus":false}\n')
  s.callback('{"v":1,"event":"said",\n')
  eq(#got, 5)
  eq(got[5][1], "state"); eq(got[5][2].meeting, true); eq(got[5][2].focus, false); eq(got[5][2].game, nil)
  eq(got[1][1], "said"); eq(got[1][2].kind, "meal"); eq(got[1][2].text, "……午饭呢？")
  eq(got[2][1], "mark"); eq(got[2][2].value, "2026-11-02")
  eq(got[3][1], "ask"); eq(got[3][2].id, 7); eq(got[3][2].what, "bed")
  eq(got[4][1], "nag"); eq(got[4][2].sit, true); eq(got[4][2].meal, false)
end)

it("没有 JSON 解码器：这几个事件不理，别的照常", function()
  local w = world()
  local got = {}
  w.client.listen(function(word) got[#got + 1] = word end)
  local s = w.sockets[1]
  s.connectDone()
  s.callback('{"v":1,"ok":true}\n')
  s.callback('{"v":1,"event":"said","kind":"meal"}\n')
  s.callback('{"v":1,"event":"touch"}\n')
  same(got, { "touch" })
end)

it("发出去的行：desk、desk-config、desk-spent、desk-event、desk-facts", function()
  local w = world()
  local flags = {}
  for _, key in ipairs(C.DESK_FLAGS) do flags[key] = false end
  w.client.desk(flags)
  w.client.deskConfig({ greet = false })
  w.client.deskSpent("download")
  w.client.deskEvent("tea")
  w.client.deskFacts(3, { tally = "今天。" })
  local lines = {}
  for i, s in ipairs(w.sockets) do s.connectDone(); lines[i] = s.written[1] end
  eq(lines[1], w.client.encodeDesk(flags) .. "\n")
  eq(lines[2], '{"v":1,"type":"desk-config","config":{"greet":false}}\n')
  eq(lines[3], '{"v":1,"type":"desk-spent","kind":"download"}\n')
  eq(lines[4], '{"v":1,"type":"desk-event","name":"tea"}\n')
  eq(lines[5], '{"v":1,"type":"desk-facts","id":3,"tally":"今天。"}\n')
end)

it("desk 的 micSelf 只在给了布尔时带上；开会自测的两个事件名发得出去", function()
  local w = world()
  local flags = {}
  for _, key in ipairs(C.DESK_FLAGS) do flags[key] = false end
  eq(w.client.encodeDesk(flags):find("micSelf", 1, true), nil)
  flags.micSelf = true
  ok(w.client.encodeDesk(flags):find('"micSelf":true', 1, true))
  w.client.deskEvent("meeting-test-on")
  w.client.deskEvent("meeting-test-off")
  local lines = {}
  for i, s in ipairs(w.sockets) do s.connectDone(); lines[i] = s.written[1] end
  same(lines, { '{"v":1,"type":"desk-event","name":"meeting-test-on"}\n', '{"v":1,"type":"desk-event","name":"meeting-test-off"}\n' })
end)

it("专注的几个事件名、分钟数、几处本机状态、像卡住了：都发得出去", function()
  local w = world()
  w.client.deskEvent("study-begin", 50)
  w.client.deskEvent("study-gone")
  w.client.deskKeep({ cursor = { file = "1.runtime.log", offset = 12 }, study = {}, use = { day = "2026-11-02", secs = 30 } })
  local lines = {}
  for i, s in ipairs(w.sockets) do s.connectDone(); lines[i] = s.written[1] end
  same(lines, {
    '{"v":1,"type":"desk-event","name":"study-begin","minutes":50}\n',
    '{"v":1,"type":"desk-event","name":"study-gone"}\n',
    '{"v":1,"type":"desk-keep","cursor":{"file":"1.runtime.log","offset":12},"study":{},"use":{"day":"2026-11-02","secs":30}}\n',
  })
  local flags = {}
  for _, key in ipairs(C.DESK_FLAGS) do flags[key] = false end
  flags.stuck = true
  ok(w.client.encodeDesk(flags):find('"stuck":true', 1, true))
end)


it("菜单栏（PRO-1330）：desk-menu 编得出、空的项是数组；pick 事件带着编号进来", function()
  eq(C.encode({ type = "desk-menu", menu = { shown = false, items = {}, tip = "", icon = false } }),
    '{"v":1,"type":"desk-menu","shown":false,"items":[],"tip":"","icon":false}')
  eq(C.encode({ type = "desk-menu", menu = { shown = true, items = {}, tip = "夏目", icon = true } }),
    '{"v":1,"type":"desk-menu","shown":true,"items":[],"tip":"夏目","icon":true}')
  local line = C.encode({ type = "desk-menu", menu = { shown = true, items = { { id = "hide", name = "藏起来", checked = false } }, tip = "夏目", icon = false } })
  ok(line:find('"items":[{', 1, true))
  ok(line:find('"id":"hide"', 1, true))
  eq(C.encode({ type = "desk-menu", menu = { shown = true } }), nil)
  eq(C.DESK_EVENTS.pick, true)
end)

T.done()

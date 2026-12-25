-- 记过的提醒和日程：plugins/natsume/ledger.lua。扩展那边是 extension/watch/ledger.ts，两边的算法和规则要一样。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq = T.it, T.eq
local L = require("plugins.natsume.ledger")

it("同一条两边算出同一个号（和 ledger.test.ts 的值一样）", function()
  eq(L.hash("r", "A", 1800000000), "2b0dee9d")
  eq(L.hash("e", "ev1", 1800000300.7), "0b42f444")
  eq(L.hash("r", "待办", 1800000000), "59b05061")
end)

it("等着的和办完的分得开", function()
  L.reset()
  L.wait("00000001", 10)
  eq(L.isDone("00000001"), false)
  L.done("00000001", 20)
  eq(L.isDone("00000001"), true)
  L.wait("00000001", 30)
  eq(L.isDone("00000001"), true)
end)

it("点过「稍后」记得住", function()
  L.reset()
  L.later("00000001", 10, 610)
  L.done("00000001", 700)
  eq(L.get("00000001").snoozed, true)
  eq(L.get("00000001").again, nil)
end)

it("对方的新记录收下；对方还不知道这边说过的，不让它重新等", function()
  L.reset()
  L.wait("00000001", 10)
  eq(L.merge({ { h = "00000001", t = 20 } }), true)
  eq(L.isDone("00000001"), true)
  eq(L.merge({ { h = "00000001", t = 30, again = 30 } }), false)
  eq(L.isDone("00000001"), true)
end)

T.done()

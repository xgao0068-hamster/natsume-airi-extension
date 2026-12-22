-- 谁是身体：plugins/natsume/body-owner.lua。
-- 用例表 test/fixtures/body-owner-cases.json 同一份也由扩展那边的 body-owner.test.ts 跑（extension/main/hammerspoon-contract.test.ts），
-- 两边读同一个文件得到的结论必须配得上：扩展只在 extension 时开窗，这里只在 extension 时不起身体，所以任何内容下都不会有两个。
local T = dofile((debug.getinfo(1, "S").source:match("^@(.*/)") or "./") .. "../../test/framework.lua")
local it, eq, ok = T.it, T.eq, T.ok
local B = require("plugins.natsume.body-owner")

local function unhex(hex) return (hex:gsub("%x%x", function(h) return string.char(tonumber(h, 16)) end)) end
local cases = hs.json.decode(T.read(T.root .. "/test/fixtures/body-owner-cases.json"))

T.section("用例表：文件内容 → 谁是身体")

ok(#cases >= 20, "用例表被读到了")
for _, case in ipairs(cases) do
  it(case.label .. " → " .. case.owner, function()
    local text = unhex(case.hex)
    eq(B.parse(text), case.owner, "parse")
    local path = T.tmp .. "/owner-" .. case.hex:sub(1, 16) .. "-" .. #text
    T.write(path, text)
    eq(B.read(path), case.owner, "read")
  end)
end

T.section("读不到的时候照旧：hammerspoon")

it("文件不存在", function()
  eq(B.read(T.tmp .. "/没有这个文件"), "hammerspoon")
end)

it("文件打不开（没有权限）", function()
  eq(B.read("/x", function() return nil, "denied", 13 end), "hammerspoon")
end)

it("打开时出错也不往外抛", function()
  eq(B.read("/x", function() error("boom") end), "hammerspoon")
end)

it("不是字符串", function()
  eq(B.parse(nil), "hammerspoon")
  eq(B.parse(5), "hammerspoon")
end)

it("路径在 Application Support 下的 natsume 目录里", function()
  eq(B.path("/home/user/Library/Application Support"), "/home/user/Library/Application Support/natsume/body-owner")
end)

T.done()

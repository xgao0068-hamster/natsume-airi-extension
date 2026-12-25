-- 菜单栏文字时钟（「10-26 14:05」，系统时钟留小表盘）。真代码在 menuclock.lua（R13 从 hammerspoon/menuclock/ 搬来）。
-- 全局 menuclock 是 hs -c 调试用的别名，和 core.get("menuclock") 是同一张表。
local M = require("plugins.menuclock.menuclock")

return {
  name = "menuclock",
  start = function(ctx)
    menuclock = M
    -- The extension can draw the clock (the file `natsume/moved` names `clock`; see hammerspoon/README.md).
    -- The first look waits one turn of the run loop, so that the order of the plugins does not matter.
    local function sync()
      local n = ctx.use("natsume")
      if n and n.takes and n.takes("clock") then
        M.stop()
        hs.menuIcon(false)
      else
        M.start()
      end
    end
    ctx.on("desktop.owned", sync)
    ctx.after(0, sync)
    return M
  end,
  stop = function() M.stop() end,
}

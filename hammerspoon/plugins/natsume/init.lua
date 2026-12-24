-- 夏目 · 核心插件：常驻桌面的她（窗口、位置、反应 / 说话 / 动嘴 / 表情、声音）。真代码在 natsume.lua，声音 voice.lua，日语对照 ja.lua
-- （R13 从 hammerspoon/natsume/ 搬来）。口令、提醒事项、设置面板是各自的 natsume-* 插件，经服务和总线来往。
-- 提供服务 natsume；夏目的启动器命令（「夏目变大」这类）由这里向启动器 register（网页那一块在 launcher.js），启动器不认识夏目。
-- 有 stop：core.reload("natsume") 时 core 把 plugins.natsume.* 从 package.loaded 清掉，重新 require 到的是磁盘上的新代码。
--
-- 谁是身体：先读 ~/Library/Application Support/natsume/body-owner（body-owner.lua）。
--   extension：身体是官方 AIRI 里的夏目扩展。这里只起薄壳（shell.lua）：不起渲染器、不开窗，
--              把说话、反应、显示、隐藏、大小经 natsume.sock 转给扩展；扩展没在跑就安静丢掉。
--   其他（文件不存在、hammerspoon、别的内容）：和以前一模一样，natsume.lua 起渲染器、开窗。
-- 切换只是改这个文件再重载 Hammerspoon（见 hammerspoon/README.md）。
local unregister

return {
  name = "natsume",
  -- No hard dependency on the launcher: when the launcher is handed to Raycast (core/launcher-owner.lua) it is not
  -- started, and Natsume, the desktop watchers, and the settings panel must still start. `after` only sets the order.
  after = { "launcher" },
  start = function(ctx)
    local paths = require("core.paths")
    local Owner = require("plugins.natsume.body-owner")
    if Owner.read(Owner.path(paths.support)) == Owner.EXTENSION then
      local ok, voice = pcall(require, "plugins.natsume.voice")
      natsume = require("plugins.natsume.thin-shell").start(ctx, {
        path = function() return paths.support .. "/natsume/natsume.sock" end,
        ja = require("plugins.natsume.ja"),
        voice = ok and voice or nil,
        log = function(text) hs.printf("natsume: %s", text) end,
      })
    else
      natsume = require("plugins.natsume.natsume").start(nil, ctx)   -- 全局 natsume 是 hs -c 调试用的别名，和 core.get("natsume") 同一张表
    end
    -- The launcher is handed to Raycast: it sends no receipt when an application is opened, so
    -- raycast-open.lua sends the same `launcher.done` line.
    local Launcher = require("core.launcher-owner")
    if Launcher.read(Launcher.path(paths.support)) == Launcher.RAYCAST then
      local ok, made = pcall(function()
        return require("plugins.natsume.raycast-open").start(ctx, function(name)
          if natsume.takes and natsume.takes("app-open") then return end   -- 扩展接管了这句（thin-shell 按它的回报）
          ctx.emit("launcher.done", "打开 " .. name .. " 了。")
        end)
      end)
      if ok then natsume.raycastOpen = made
      else hs.printf("natsume: raycast-open did not start") end
    end
    ctx.provide("natsume", natsume)                 -- 拆出去的插件（提醒事项……）要她说话、做动作时 use("natsume")
    -- The launcher is not there (handed to Raycast, or a fake in a unit test): no commands are hung on it.
    -- When it starts later (core.reload("launcher")), `launcher.start` hangs them again.
    local registered
    local function register()
      local L = ctx.use("launcher")
      if not L or not L.register or L == registered then return end
      if unregister then unregister() end
      registered = L
      unregister = L.register({
        name = "natsume",
        js = ctx.here .. "launcher.js",
        -- 收起启动器，交给夏目（natsume.lua 听 natsume.command）
        messages = { natsume = function(msg) if msg.cmd then L.hide(false); ctx.emit("natsume.command", msg.cmd) end end },
      })
    end
    register()
    ctx.on("launcher.start", register)
    return natsume
  end,
  stop = function()
    if unregister then unregister(); unregister = nil end
    if natsume and natsume.stop then natsume.stop() end
  end,
}

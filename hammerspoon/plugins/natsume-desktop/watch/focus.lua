-- 乙2 勿扰时安静：系统不让直接读专注模式，由「快捷指令」的两条自动化（专注打开 / 关闭）往
-- ~/Library/Caches/zhimo-natsume/focus 写 on / off，这里盯着那个文件夹。文件不存在当作没开。
-- 开着时不主动说话、不溜达（gate 看 flags.focus）；你点她、跟她说话照常理你。
local Fo = {}

Fo.dir = os.getenv("HOME") .. "/Library/Caches/zhimo-natsume"
Fo.file = Fo.dir .. "/focus"

function Fo.read()
  local f = io.open(Fo.file, "r")
  if not f then return false end
  local s = f:read("a") or ""
  f:close()
  return s:match("^%s*on") ~= nil
end

function Fo.start(D)
  local C, F = D.ctx, D.flags
  hs.fs.mkdir(Fo.dir)
  -- 勿扰开关这件事：自己读文件的和扩展说的（remote.lua）都走这里
  local function apply(on)
    local was = F.focus
    F.focus = on
    if on ~= was then
      D.log("focus", { on = on })
      D.emit("focus", on)          -- 微信：勿扰前后比未读数（微3）
      C.emit("desktop.dnd", on)    -- 身体在扩展里时，薄壳凭这个让她藏起、回来（thin-shell.lua）
    end
  end
  local function update()
    if D.taken and D.taken("focus") then return end
    apply(D.cfg.focus ~= false and Fo.read())
  end
  function Fo.apply(on) apply(on == true) end
  Fo.handover = update
  update()
  C.keep(hs.pathwatcher.new(Fo.dir, function(paths)
    for _, p in ipairs(paths) do if p:match("/focus$") then return update() end end
  end):start())
  C.on("settings.changed", function(k) if k == nil or k == "desktop.focus" then update() end end)
  Fo.update = update
  return Fo
end

return Fo

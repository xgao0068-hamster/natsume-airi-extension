-- Whether Hammerspoon was retired: the Natsume extension has taken everything over.
--
-- The file `~/Library/Application Support/natsume/hammerspoon-off` says so. While it is there, init.lua
-- starts nothing but the command line connection. `scripts/hammerspoon.ts off` writes it, and
-- `scripts/hammerspoon.ts on` deletes it. Only the presence of the file counts, not its text.
local R = {}

R.FILE = "hammerspoon-off"

-- `support` is the Application Support folder of the user.
function R.path(support)
  return support .. "/natsume/" .. R.FILE
end

-- path -> true when the file is there. A file that cannot be opened counts as not there: the default is
-- to start. `open` is io.open, and a test passes its own.
function R.off(path, open)
  path = path or R.path((os.getenv("HOME") or "") .. "/Library/Application Support")
  local ok, file = pcall(open or io.open, path, "r")
  if not ok or not file then return false end
  file:close()
  return true
end

return R

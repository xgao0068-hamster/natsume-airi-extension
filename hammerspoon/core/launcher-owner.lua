-- Who owns the ⌘Space key: the Hammerspoon launcher or Raycast.
--
-- A small file holds one word. `raycast` means the launcher group of plugins.json (`launcher` and every
-- `launcher-*` plugin) is not started at all: no hotkey, no window, no background task. Every other state
-- keeps the launcher as it was: a missing file, a file that cannot be read, an empty file, a long file, or
-- any other word. The default is the launcher, so a machine changes only when somebody writes the word.
local L = {}

L.RAYCAST = "raycast"
L.HAMMERSPOON = "hammerspoon"
-- A longer file is not a valid value and is not read.
L.MAX_BYTES = 64
-- The name of the group in plugins.json.
L.GROUP = "launcher"

-- text -> "raycast" | "hammerspoon"
function L.parse(text)
  if type(text) ~= "string" or #text > L.MAX_BYTES then return L.HAMMERSPOON end
  if text:match("^%s*(.-)%s*$") == L.RAYCAST then return L.RAYCAST end
  return L.HAMMERSPOON
end

-- `support` is the Application Support folder of the user.
function L.path(support)
  return support .. "/natsume/launcher-owner"
end

-- path -> "raycast" | "hammerspoon". `open` is io.open, and a test passes its own.
function L.read(path, open)
  open = open or io.open
  local ok, file = pcall(open, path, "rb")
  if not ok or not file then return L.HAMMERSPOON end
  local text
  local size = file:seek("end")
  if size and size <= L.MAX_BYTES then
    file:seek("set", 0)
    text = file:read("a")
  end
  file:close()
  return L.parse(text)
end

return L

-- Who is the body: Hammerspoon or the AIRI extension.
--
-- A small file holds one word. `extension` means the extension draws Natsume and this plugin must not
-- start the renderer or open a window. Every other state means Hammerspoon keeps the body as it was:
-- a missing file, a file that cannot be read, an empty file, a longer file, or any other word.
--
-- The extension reads the same file (extension/main/body-owner.ts) and opens its window only for the
-- exact word `extension`. Both sides use the same rule, so for every content of the file at most one
-- of them has a body. The cases in test/fixtures/body-owner-cases.json run against both
-- implementations.
local B = {}

-- Like the extension: a file with more than this many UTF-16 units is not a valid value.
B.MAX_UNITS = 64
-- A file this big has more than MAX_UNITS units in any case. It is not read.
B.MAX_BYTES = 4096
B.EXTENSION = "extension"
B.HAMMERSPOON = "hammerspoon"

-- The whitespace that JavaScript `String.prototype.trim` removes, in UTF-8. The extension trims with
-- it, so the plugin has to remove the same characters (for example a byte order mark).
local SPACES = {
  "\t", "\n", "\v", "\f", "\r", " ",
  "\u{A0}", "\u{1680}", "\u{2000}", "\u{2001}", "\u{2002}", "\u{2003}", "\u{2004}", "\u{2005}",
  "\u{2006}", "\u{2007}", "\u{2008}", "\u{2009}", "\u{200A}", "\u{2028}", "\u{2029}", "\u{202F}",
  "\u{205F}", "\u{3000}", "\u{FEFF}",
}

local function startsWithSpace(text, at)
  for _, space in ipairs(SPACES) do
    if text:sub(at, at + #space - 1) == space then return #space end
  end
  return nil
end

local function endsWithSpace(text, upto)
  for _, space in ipairs(SPACES) do
    if upto >= #space and text:sub(upto - #space + 1, upto) == space then return #space end
  end
  return nil
end

local function trim(text)
  local first, last = 1, #text
  while first <= last do
    local size = startsWithSpace(text, first)
    if not size then break end
    first = first + size
  end
  while last >= first do
    local size = endsWithSpace(text, last)
    if not size then break end
    last = last - size
  end
  return text:sub(first, last)
end

-- The length that JavaScript reports: a character above U+FFFF counts twice.
local function units(text)
  local count = 0
  for _, code in utf8.codes(text) do count = count + (code > 0xFFFF and 2 or 1) end
  return count
end

-- text -> "extension" | "hammerspoon"
function B.parse(text)
  if type(text) ~= "string" or utf8.len(text) == nil then return B.HAMMERSPOON end
  if units(text) > B.MAX_UNITS then return B.HAMMERSPOON end
  if trim(text) == B.EXTENSION then return B.EXTENSION end
  return B.HAMMERSPOON
end

-- The place of the file. `support` is the Application Support folder of the user.
function B.path(support)
  return support .. "/natsume/body-owner"
end

-- path -> "extension" | "hammerspoon". A file that cannot be opened or read is `hammerspoon`.
-- `open` is io.open, and a test passes its own.
function B.read(path, open)
  open = open or io.open
  local ok, file = pcall(open, path, "rb")
  if not ok or not file then return B.HAMMERSPOON end
  local text
  local size = file:seek("end")
  if size and size <= B.MAX_BYTES then
    file:seek("set", 0)
    text = file:read("a")
  end
  file:close()
  return B.parse(text)
end

return B

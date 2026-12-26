-- Synthetic fixture authored for this repository (MIT). It is NOT taken from any obfuscator.
-- It exercises the static passes where the folded value sits in expression positions.
local up = string.char(104, 105):upper()
print(up)
local esc = "tab:\9|nl:\10|quote:\34|bs:\92"
print(#esc, esc:byte(4), esc:byte(5))
local z = "a\z
           b"
print(z)
print("\u{48}\u{49}", "\x41\66")
print(string.char())
local t = { string.char(79, 75) }
print(t[1])
print(("x"):rep(3), string.char(65, 66):lower())

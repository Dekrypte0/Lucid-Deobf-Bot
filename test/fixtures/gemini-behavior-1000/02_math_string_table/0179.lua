local success = pcall(function()
    local s = utf8.char(73)
    assert(utf8.len(s) == 1)
    local first = utf8.codepoint(s)
    assert(first == 73)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

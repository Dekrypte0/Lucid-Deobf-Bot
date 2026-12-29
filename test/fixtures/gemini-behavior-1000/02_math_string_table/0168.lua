local success = pcall(function()
    local s = string.format("v=%d:%04d", 7, 49)
    assert(string.find(s, "v=7:", 1, true) == 1)
    assert(string.sub(s, 1, 2) == "v=")
end)

if success then
    print("ud")
else
    error("dtc bro")
end

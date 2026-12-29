local success = pcall(function()
    local s = string.format("v=%d:%04d", 10, 70)
    assert(string.find(s, "v=10:", 1, true) == 1)
    assert(string.sub(s, 1, 2) == "v=")
end)

if success then
    print("ud")
else
    error("dtc bro")
end

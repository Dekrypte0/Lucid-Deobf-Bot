local success = pcall(function()
    local s = "alpha-1-beta-2"
    local p = string.split(s, "-")
    assert(#p == 4)
    assert(p[1] == "alpha")
    assert(p[2] == "1")
    assert(p[3] == "beta")
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local s = "alpha-5-beta-6"
    local p = string.split(s, "-")
    assert(#p == 4)
    assert(p[1] == "alpha")
    assert(p[2] == "5")
    assert(p[3] == "beta")
end)

if success then
    print("ud")
else
    error("dtc bro")
end

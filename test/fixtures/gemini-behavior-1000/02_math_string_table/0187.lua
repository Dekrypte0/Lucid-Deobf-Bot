local success = pcall(function()
    local s = "alpha-9-beta-10"
    local p = string.split(s, "-")
    assert(#p == 4)
    assert(p[1] == "alpha")
    assert(p[2] == "9")
    assert(p[3] == "beta")
end)

if success then
    print("ud")
else
    error("dtc bro")
end

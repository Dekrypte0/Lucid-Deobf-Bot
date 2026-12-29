local success = pcall(function()
    local s = "alpha-6-beta-7"
    local p = string.split(s, "-")
    assert(#p == 4)
    assert(p[1] == "alpha")
    assert(p[2] == "6")
    assert(p[3] == "beta")
end)

if success then
    print("ud")
else
    error("dtc bro")
end

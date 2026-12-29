local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 5, s = "v5", b = true, a = {5, 6}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 5)
    assert(decoded.s == "v5")
    assert(decoded.b == true)
    assert(decoded.a[2] == 6)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

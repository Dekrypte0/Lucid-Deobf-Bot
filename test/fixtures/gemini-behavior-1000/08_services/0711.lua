local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 2, s = "v2", b = true, a = {2, 3}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 2)
    assert(decoded.s == "v2")
    assert(decoded.b == true)
    assert(decoded.a[2] == 3)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

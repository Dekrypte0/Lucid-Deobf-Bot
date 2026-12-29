local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 7, s = "v7", b = true, a = {7, 8}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 7)
    assert(decoded.s == "v7")
    assert(decoded.b == true)
    assert(decoded.a[2] == 8)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

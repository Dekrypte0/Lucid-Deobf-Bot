local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 1, s = "v1", b = true, a = {1, 2}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 1)
    assert(decoded.s == "v1")
    assert(decoded.b == true)
    assert(decoded.a[2] == 2)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

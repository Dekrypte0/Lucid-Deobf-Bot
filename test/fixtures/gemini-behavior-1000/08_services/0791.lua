local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 10, s = "v10", b = true, a = {10, 11}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 10)
    assert(decoded.s == "v10")
    assert(decoded.b == true)
    assert(decoded.a[2] == 11)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

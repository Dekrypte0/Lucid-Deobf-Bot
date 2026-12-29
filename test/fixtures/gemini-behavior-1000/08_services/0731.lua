local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 4, s = "v4", b = true, a = {4, 5}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 4)
    assert(decoded.s == "v4")
    assert(decoded.b == true)
    assert(decoded.a[2] == 5)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

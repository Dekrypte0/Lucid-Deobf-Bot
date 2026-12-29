local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 9, s = "v9", b = true, a = {9, 10}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 9)
    assert(decoded.s == "v9")
    assert(decoded.b == true)
    assert(decoded.a[2] == 10)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

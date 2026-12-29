local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 3, s = "v3", b = true, a = {3, 4}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 3)
    assert(decoded.s == "v3")
    assert(decoded.b == true)
    assert(decoded.a[2] == 4)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

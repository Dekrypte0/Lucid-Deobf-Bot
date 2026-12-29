local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 8, s = "v8", b = true, a = {8, 9}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 8)
    assert(decoded.s == "v8")
    assert(decoded.b == true)
    assert(decoded.a[2] == 9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

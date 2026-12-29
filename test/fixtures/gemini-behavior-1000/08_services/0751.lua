local success = pcall(function()
    local h = game:GetService("HttpService")
    local t = {n = 6, s = "v6", b = true, a = {6, 7}}
    local encoded = h:JSONEncode(t)
    local decoded = h:JSONDecode(encoded)
    assert(decoded.n == 6)
    assert(decoded.s == "v6")
    assert(decoded.b == true)
    assert(decoded.a[2] == 7)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local a = Vector3.new(4, 5, 6)
    assert(math.abs(a.Magnitude - 8.77496438739212) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

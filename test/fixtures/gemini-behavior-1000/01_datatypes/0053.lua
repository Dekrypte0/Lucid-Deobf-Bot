local success = pcall(function()
    local a = Vector3.new(7, 8, 9)
    assert(math.abs(a.Magnitude - 13.9283882771841) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

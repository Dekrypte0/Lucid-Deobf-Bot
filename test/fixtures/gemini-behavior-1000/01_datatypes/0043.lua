local success = pcall(function()
    local a = Vector3.new(6, 7, 8)
    assert(math.abs(a.Magnitude - 12.2065556157337) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

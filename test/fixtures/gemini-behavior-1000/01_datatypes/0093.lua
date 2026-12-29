local success = pcall(function()
    local a = Vector3.new(11, 12, 13)
    assert(math.abs(a.Magnitude - 20.8326666559997) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

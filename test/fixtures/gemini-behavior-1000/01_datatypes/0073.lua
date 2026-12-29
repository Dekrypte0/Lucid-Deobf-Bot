local success = pcall(function()
    local a = Vector3.new(9, 10, 11)
    assert(math.abs(a.Magnitude - 17.3781471969828) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

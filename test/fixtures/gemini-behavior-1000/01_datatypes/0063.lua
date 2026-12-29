local success = pcall(function()
    local a = Vector3.new(8, 9, 10)
    assert(math.abs(a.Magnitude - 15.6524758424985) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

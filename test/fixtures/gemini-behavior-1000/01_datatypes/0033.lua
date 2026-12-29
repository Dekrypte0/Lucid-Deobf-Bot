local success = pcall(function()
    local a = Vector3.new(5, 6, 7)
    assert(math.abs(a.Magnitude - 10.4880884817015) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

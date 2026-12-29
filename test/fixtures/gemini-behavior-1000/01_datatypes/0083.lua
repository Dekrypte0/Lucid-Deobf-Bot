local success = pcall(function()
    local a = Vector3.new(10, 11, 12)
    assert(math.abs(a.Magnitude - 19.1049731745428) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

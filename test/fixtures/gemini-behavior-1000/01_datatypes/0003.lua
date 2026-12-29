local success = pcall(function()
    local a = Vector3.new(2, 3, 4)
    assert(math.abs(a.Magnitude - 5.3851648071345) < 1e-9)
    local u = a.Unit
    assert(math.abs(u.Magnitude - 1) < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local a = Vector3.new(4, 6, 8)
    local b = Vector3.new(14, 16, 18)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(9.0, 11.0, 13.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

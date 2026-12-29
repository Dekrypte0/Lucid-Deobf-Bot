local success = pcall(function()
    local a = Vector3.new(2, 4, 6)
    local b = Vector3.new(12, 14, 16)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(7.0, 9.0, 11.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

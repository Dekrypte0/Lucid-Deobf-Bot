local success = pcall(function()
    local a = Vector3.new(7, 9, 11)
    local b = Vector3.new(17, 19, 21)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(12.0, 14.0, 16.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

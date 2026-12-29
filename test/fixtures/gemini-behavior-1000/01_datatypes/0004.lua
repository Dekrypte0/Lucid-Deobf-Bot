local success = pcall(function()
    local a = Vector3.new(1, 3, 5)
    local b = Vector3.new(11, 13, 15)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(6.0, 8.0, 10.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local a = Vector3.new(10, 12, 14)
    local b = Vector3.new(20, 22, 24)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(15.0, 17.0, 19.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local a = Vector3.new(6, 8, 10)
    local b = Vector3.new(16, 18, 20)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(11.0, 13.0, 15.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local a = Vector3.new(8, 10, 12)
    local b = Vector3.new(18, 20, 22)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(13.0, 15.0, 17.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

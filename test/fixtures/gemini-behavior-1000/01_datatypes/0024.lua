local success = pcall(function()
    local a = Vector3.new(3, 5, 7)
    local b = Vector3.new(13, 15, 17)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(8.0, 10.0, 12.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

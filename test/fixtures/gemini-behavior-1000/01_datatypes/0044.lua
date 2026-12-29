local success = pcall(function()
    local a = Vector3.new(5, 7, 9)
    local b = Vector3.new(15, 17, 19)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(10.0, 12.0, 14.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

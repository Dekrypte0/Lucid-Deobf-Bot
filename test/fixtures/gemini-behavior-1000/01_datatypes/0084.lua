local success = pcall(function()
    local a = Vector3.new(9, 11, 13)
    local b = Vector3.new(19, 21, 23)
    local c = a:Lerp(b, 0.5)
    assert((c - Vector3.new(14.0, 16.0, 18.0)).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

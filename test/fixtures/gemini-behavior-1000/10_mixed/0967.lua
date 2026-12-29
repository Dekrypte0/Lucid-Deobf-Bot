local success = pcall(function()
    local a = Vector3.new(7, 9, 11)
    local b = Vector3.new(12, 14, 16)
    local cf = CFrame.lookAt(a, b)
    assert((cf.Position - a).Magnitude < 1e-9)
    local forward = cf.LookVector
    local expected = (b - a).Unit
    assert((forward - expected).Magnitude < 1e-6)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

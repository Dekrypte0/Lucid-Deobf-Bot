local success = pcall(function()
    local a = CFrame.new(3, 4, 5)
    local b = CFrame.new(6, 7, 8)
    local c = a * b
    local recovered = a:ToObjectSpace(c)
    assert((recovered.Position - b.Position).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

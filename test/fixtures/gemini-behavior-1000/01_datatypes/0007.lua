local success = pcall(function()
    local a = CFrame.new(1, 2, 3)
    local b = CFrame.new(4, 5, 6)
    local c = a * b
    local recovered = a:ToObjectSpace(c)
    assert((recovered.Position - b.Position).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

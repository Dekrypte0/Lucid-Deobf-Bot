local success = pcall(function()
    local a = CFrame.new(6, 7, 8)
    local b = CFrame.new(9, 10, 11)
    local c = a * b
    local recovered = a:ToObjectSpace(c)
    assert((recovered.Position - b.Position).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

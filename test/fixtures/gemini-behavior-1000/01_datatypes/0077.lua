local success = pcall(function()
    local a = CFrame.new(8, 9, 10)
    local b = CFrame.new(11, 12, 13)
    local c = a * b
    local recovered = a:ToObjectSpace(c)
    assert((recovered.Position - b.Position).Magnitude < 1e-9)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

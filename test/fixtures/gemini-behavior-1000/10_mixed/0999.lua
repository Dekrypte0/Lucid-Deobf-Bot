local success = pcall(function()
    local p = Instance.new("Part")
    p.CFrame = CFrame.new(10, 11, 12) * CFrame.Angles(0, math.rad(50), 0)
    local localPoint = Vector3.new(1, 2, 3)
    local worldPoint = p.CFrame:PointToWorldSpace(localPoint)
    local recovered = p.CFrame:PointToObjectSpace(worldPoint)
    assert((recovered - localPoint).Magnitude < 1e-6)
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local p = game:GetService("PathfindingService")
    local path = p:CreatePath({AgentRadius = 2.2, AgentHeight = 5.2, AgentCanJump = true})
    assert(typeof(path) == "Instance")
    assert(path:IsA("Path"))
end)

if success then
    print("ud")
else
    error("dtc bro")
end

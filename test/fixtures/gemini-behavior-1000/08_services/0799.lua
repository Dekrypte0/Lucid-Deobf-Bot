local success = pcall(function()
    local p = game:GetService("PathfindingService")
    local path = p:CreatePath({AgentRadius = 3.0, AgentHeight = 6.0, AgentCanJump = true})
    assert(typeof(path) == "Instance")
    assert(path:IsA("Path"))
end)

if success then
    print("ud")
else
    error("dtc bro")
end

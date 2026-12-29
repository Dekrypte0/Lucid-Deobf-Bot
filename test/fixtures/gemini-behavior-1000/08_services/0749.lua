local success = pcall(function()
    local p = game:GetService("PathfindingService")
    local path = p:CreatePath({AgentRadius = 2.5, AgentHeight = 5.5, AgentCanJump = true})
    assert(typeof(path) == "Instance")
    assert(path:IsA("Path"))
end)

if success then
    print("ud")
else
    error("dtc bro")
end

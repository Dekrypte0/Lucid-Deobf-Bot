local success = pcall(function()
    local p = game:GetService("PathfindingService")
    local path = p:CreatePath({AgentRadius = 2.6, AgentHeight = 5.6, AgentCanJump = true})
    assert(typeof(path) == "Instance")
    assert(path:IsA("Path"))
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local a = game:GetService("Workspace")
    local b = game:GetService("Workspace")
    assert(a == b)
    assert(a == workspace)
end)

if success then
    print("ud")
else
    error("dtc bro")
end

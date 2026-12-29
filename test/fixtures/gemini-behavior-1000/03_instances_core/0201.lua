local success = pcall(function()
    local f = Instance.new("Folder")
    f.Name = "BehaviorFolder1"
    local p = Instance.new("Part")
    p.Name = "Child1"
    p.Parent = f
    assert(p.Parent == f)
    assert(f:FindFirstChild("Child1") == p)
    assert(#f:GetChildren() == 1)
    p:Destroy()
    assert(#f:GetChildren() == 0)
    f:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

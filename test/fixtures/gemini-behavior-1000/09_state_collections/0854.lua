local success = pcall(function()
    local root = Instance.new("Folder")
    local x = Instance.new("Part")
    x.Name = "A6"
    x.Parent = root
    local clone = root:Clone()
    local cp = clone:FindFirstChild("A6")
    assert(cp ~= nil)
    assert(cp ~= x)
    assert(cp.Name == x.Name)
    clone:Destroy()
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local p = Instance.new("Folder")
    local x = Instance.new("Part")
    local seen = false
    local c = x.AncestryChanged:Connect(function(_, parent) if parent == p then seen = true end end)
    x.Parent = p
    task.wait()
    assert(seen)
    c:Disconnect()
    p:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

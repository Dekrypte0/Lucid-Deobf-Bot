local success = pcall(function()
    local root = Instance.new("Folder")
    root.Name = "Root10"
    for i = 1, 5 do
        local x = Instance.new("Folder")
        x.Name = "N" .. i
        x.Parent = root
    end
    assert(#root:GetChildren() == 5)
    assert(root:FindFirstChild("N3") ~= nil)
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

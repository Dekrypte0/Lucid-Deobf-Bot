local success = pcall(function()
    local root = Instance.new("Folder")
    local a = Instance.new("Folder")
    local b = Instance.new("Folder")
    a.Parent = root
    b.Parent = root
    assert(a:GetFullName() ~= b:GetFullName() or a.Name == b.Name)
    a.Name = "A4"
    b.Name = "B4"
    assert(a:GetFullName() ~= b:GetFullName())
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

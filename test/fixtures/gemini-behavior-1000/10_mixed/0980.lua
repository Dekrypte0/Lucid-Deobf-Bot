local success = pcall(function()
    local root = Instance.new("Folder")
    local f = Instance.new("BindableFunction")
    f.OnInvoke = function(name)
        local x = Instance.new("Folder")
        x.Name = name
        x.Parent = root
        return x
    end
    local a = f:Invoke("A8")
    local b = f:Invoke("B8")
    assert(a.Parent == root and b.Parent == root)
    assert(root:FindFirstChild("A8") == a)
    assert(root:FindFirstChild("B8") == b)
    f:Destroy()
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

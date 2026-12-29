local success = pcall(function()
    local root = Instance.new("Folder")
    local f = Instance.new("BindableFunction")
    f.OnInvoke = function(name)
        local x = Instance.new("Folder")
        x.Name = name
        x.Parent = root
        return x
    end
    local a = f:Invoke("A10")
    local b = f:Invoke("B10")
    assert(a.Parent == root and b.Parent == root)
    assert(root:FindFirstChild("A10") == a)
    assert(root:FindFirstChild("B10") == b)
    f:Destroy()
    root:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

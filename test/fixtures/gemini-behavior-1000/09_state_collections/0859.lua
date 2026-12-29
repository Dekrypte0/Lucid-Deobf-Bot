local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before6"
    assert(x.Name == "Before6")
    x.Name = "After6"
    assert(x.Name == "After6")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

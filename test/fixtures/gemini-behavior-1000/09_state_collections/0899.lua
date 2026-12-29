local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before10"
    assert(x.Name == "Before10")
    x.Name = "After10"
    assert(x.Name == "After10")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

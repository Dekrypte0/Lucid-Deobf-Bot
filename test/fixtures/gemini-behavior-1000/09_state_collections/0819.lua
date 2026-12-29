local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before2"
    assert(x.Name == "Before2")
    x.Name = "After2"
    assert(x.Name == "After2")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

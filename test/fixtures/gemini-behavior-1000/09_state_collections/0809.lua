local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before1"
    assert(x.Name == "Before1")
    x.Name = "After1"
    assert(x.Name == "After1")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

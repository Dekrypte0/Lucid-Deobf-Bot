local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before3"
    assert(x.Name == "Before3")
    x.Name = "After3"
    assert(x.Name == "After3")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

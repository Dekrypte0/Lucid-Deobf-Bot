local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before4"
    assert(x.Name == "Before4")
    x.Name = "After4"
    assert(x.Name == "After4")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

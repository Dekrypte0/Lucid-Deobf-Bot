local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before5"
    assert(x.Name == "Before5")
    x.Name = "After5"
    assert(x.Name == "After5")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

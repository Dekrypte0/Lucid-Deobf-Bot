local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before9"
    assert(x.Name == "Before9")
    x.Name = "After9"
    assert(x.Name == "After9")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

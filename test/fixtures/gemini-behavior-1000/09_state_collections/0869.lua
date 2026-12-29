local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before7"
    assert(x.Name == "Before7")
    x.Name = "After7"
    assert(x.Name == "After7")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

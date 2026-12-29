local success = pcall(function()
    local x = Instance.new("Part")
    x.Name = "Before8"
    assert(x.Name == "Before8")
    x.Name = "After8"
    assert(x.Name == "After8")
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 1.2
    x.Range = 14
    x.Shadows = false
    assert(x.Brightness == 1.2)
    assert(x.Range == 14)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

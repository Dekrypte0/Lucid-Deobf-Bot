local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 1.4
    x.Range = 15
    x.Shadows = true
    assert(x.Brightness == 1.4)
    assert(x.Range == 15)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

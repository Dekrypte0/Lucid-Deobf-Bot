local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 1.8
    x.Range = 17
    x.Shadows = true
    assert(x.Brightness == 1.8)
    assert(x.Range == 17)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

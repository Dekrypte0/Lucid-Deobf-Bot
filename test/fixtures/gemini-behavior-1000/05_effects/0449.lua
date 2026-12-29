local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 1.0
    x.Range = 13
    x.Shadows = true
    assert(x.Brightness == 1.0)
    assert(x.Range == 13)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

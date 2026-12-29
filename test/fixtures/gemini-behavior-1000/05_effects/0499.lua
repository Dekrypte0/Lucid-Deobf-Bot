local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 2.0
    x.Range = 18
    x.Shadows = false
    assert(x.Brightness == 2.0)
    assert(x.Range == 18)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

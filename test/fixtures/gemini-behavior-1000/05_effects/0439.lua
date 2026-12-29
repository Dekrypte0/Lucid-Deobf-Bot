local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 0.8
    x.Range = 12
    x.Shadows = false
    assert(x.Brightness == 0.8)
    assert(x.Range == 12)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

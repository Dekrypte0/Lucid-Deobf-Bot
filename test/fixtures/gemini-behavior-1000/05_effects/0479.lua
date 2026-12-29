local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 1.6
    x.Range = 16
    x.Shadows = false
    assert(x.Brightness == 1.6)
    assert(x.Range == 16)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 0.6
    x.Range = 11
    x.Shadows = true
    assert(x.Brightness == 0.6)
    assert(x.Range == 11)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

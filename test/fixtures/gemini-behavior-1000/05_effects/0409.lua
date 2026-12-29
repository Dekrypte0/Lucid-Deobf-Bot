local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 0.2
    x.Range = 9
    x.Shadows = true
    assert(x.Brightness == 0.2)
    assert(x.Range == 9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

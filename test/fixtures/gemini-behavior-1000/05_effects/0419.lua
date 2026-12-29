local success = pcall(function()
    local x = Instance.new("PointLight")
    x.Brightness = 0.4
    x.Range = 10
    x.Shadows = false
    assert(x.Brightness == 0.4)
    assert(x.Range == 10)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

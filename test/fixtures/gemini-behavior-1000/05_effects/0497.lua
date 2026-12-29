local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 1.0
    x.Size = 20
    x.Threshold = 0.50
    assert(math.abs(x.Intensity - 1.0) < 1e-6)
    assert(x.Size == 20)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

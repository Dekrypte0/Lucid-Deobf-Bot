local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.7
    x.Size = 17
    x.Threshold = 0.35
    assert(math.abs(x.Intensity - 0.7) < 1e-6)
    assert(x.Size == 17)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

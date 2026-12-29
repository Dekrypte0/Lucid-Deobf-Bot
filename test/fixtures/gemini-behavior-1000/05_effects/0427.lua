local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.3
    x.Size = 13
    x.Threshold = 0.15
    assert(math.abs(x.Intensity - 0.3) < 1e-6)
    assert(x.Size == 13)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

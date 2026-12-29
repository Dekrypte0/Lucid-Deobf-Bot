local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.4
    x.Size = 14
    x.Threshold = 0.20
    assert(math.abs(x.Intensity - 0.4) < 1e-6)
    assert(x.Size == 14)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

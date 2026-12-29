local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.6
    x.Size = 16
    x.Threshold = 0.30
    assert(math.abs(x.Intensity - 0.6) < 1e-6)
    assert(x.Size == 16)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

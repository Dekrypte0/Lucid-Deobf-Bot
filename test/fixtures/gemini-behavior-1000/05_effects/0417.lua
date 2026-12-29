local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.2
    x.Size = 12
    x.Threshold = 0.10
    assert(math.abs(x.Intensity - 0.2) < 1e-6)
    assert(x.Size == 12)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

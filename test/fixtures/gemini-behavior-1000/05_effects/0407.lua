local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.1
    x.Size = 11
    x.Threshold = 0.05
    assert(math.abs(x.Intensity - 0.1) < 1e-6)
    assert(x.Size == 11)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

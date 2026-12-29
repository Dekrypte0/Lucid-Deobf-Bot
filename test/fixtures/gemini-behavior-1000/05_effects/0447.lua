local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.5
    x.Size = 15
    x.Threshold = 0.25
    assert(math.abs(x.Intensity - 0.5) < 1e-6)
    assert(x.Size == 15)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

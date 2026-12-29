local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.8
    x.Size = 18
    x.Threshold = 0.40
    assert(math.abs(x.Intensity - 0.8) < 1e-6)
    assert(x.Size == 18)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

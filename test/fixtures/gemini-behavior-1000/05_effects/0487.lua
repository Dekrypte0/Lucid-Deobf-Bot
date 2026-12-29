local success = pcall(function()
    local x = Instance.new("BloomEffect")
    x.Intensity = 0.9
    x.Size = 19
    x.Threshold = 0.45
    assert(math.abs(x.Intensity - 0.9) < 1e-6)
    assert(x.Size == 19)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

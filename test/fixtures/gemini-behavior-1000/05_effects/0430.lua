local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -3
    x.MidGain = 1.5
    x.LowGain = 3
    assert(x.HighGain == -3)
    assert(x.LowGain == 3)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

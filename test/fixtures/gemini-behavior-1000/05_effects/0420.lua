local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -2
    x.MidGain = 1.0
    x.LowGain = 2
    assert(x.HighGain == -2)
    assert(x.LowGain == 2)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

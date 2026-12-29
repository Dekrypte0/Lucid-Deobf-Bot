local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -8
    x.MidGain = 4.0
    x.LowGain = 8
    assert(x.HighGain == -8)
    assert(x.LowGain == 8)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

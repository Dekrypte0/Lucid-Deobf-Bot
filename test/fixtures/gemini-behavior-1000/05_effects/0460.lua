local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -6
    x.MidGain = 3.0
    x.LowGain = 6
    assert(x.HighGain == -6)
    assert(x.LowGain == 6)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -4
    x.MidGain = 2.0
    x.LowGain = 4
    assert(x.HighGain == -4)
    assert(x.LowGain == 4)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

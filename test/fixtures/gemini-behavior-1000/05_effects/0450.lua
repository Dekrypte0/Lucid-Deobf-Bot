local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -5
    x.MidGain = 2.5
    x.LowGain = 5
    assert(x.HighGain == -5)
    assert(x.LowGain == 5)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -10
    x.MidGain = 5.0
    x.LowGain = 10
    assert(x.HighGain == -10)
    assert(x.LowGain == 10)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

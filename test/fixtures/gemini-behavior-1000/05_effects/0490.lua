local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -9
    x.MidGain = 4.5
    x.LowGain = 9
    assert(x.HighGain == -9)
    assert(x.LowGain == 9)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

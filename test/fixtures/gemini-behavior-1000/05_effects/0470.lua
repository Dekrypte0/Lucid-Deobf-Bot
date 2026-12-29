local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -7
    x.MidGain = 3.5
    x.LowGain = 7
    assert(x.HighGain == -7)
    assert(x.LowGain == 7)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

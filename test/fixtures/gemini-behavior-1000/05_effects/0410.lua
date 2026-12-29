local success = pcall(function()
    local x = Instance.new("EqualizerSoundEffect")
    x.HighGain = -1
    x.MidGain = 0.5
    x.LowGain = 1
    assert(x.HighGain == -1)
    assert(x.LowGain == 1)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end

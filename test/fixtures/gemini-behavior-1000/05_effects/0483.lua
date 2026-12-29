local success = pcall(function()
    local x = Instance.new("ParticleEmitter")
    x.Rate = 19
    x.Speed = NumberRange.new(9, 11)
    x.Lifetime = NumberRange.new(1.9, 2.9)
    assert(x.Rate == 19)
    assert(x.Speed.Min == 9 and x.Speed.Max == 11)
    x:Destroy()
end)

if success then
    print("ud")
else
    error("dtc bro")
end
